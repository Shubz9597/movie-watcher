package library

import (
	"context"
	"fmt"
)

// ReclassifyAnime files saved "series" under anime when isAnime says they
// are. Titles saved before the Library checked (2026-12-07: JoJo, Dan Da Dan,
// Dragon Ball … sat on the Series shelf) are moved once; each household whose
// shelves change gets a new revision so its devices reload the Library.
// Returns how many titles moved.
func (s *Store) ReclassifyAnime(ctx context.Context, isAnime func(canonicalID string) bool) (int, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT household_id, canonical_id FROM library_memberships WHERE media_kind=$1`, KindSeries)
	if err != nil {
		return 0, fmt.Errorf("read saved series: %w", err)
	}
	byHousehold := map[int64][]string{}
	for rows.Next() {
		var household int64
		var id string
		if err := rows.Scan(&household, &id); err != nil {
			rows.Close()
			return 0, fmt.Errorf("read saved series: %w", err)
		}
		if isAnime(id) {
			byHousehold[household] = append(byHousehold[household], id)
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, fmt.Errorf("read saved series: %w", err)
	}
	moved := 0
	for household, ids := range byHousehold {
		n, err := s.moveToAnime(ctx, household, ids)
		if err != nil {
			return moved, err
		}
		moved += n
	}
	return moved, nil
}

func (s *Store) moveToAnime(ctx context.Context, household int64, ids []string) (int, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return 0, fmt.Errorf("begin library transaction: %w", err)
	}
	defer tx.Rollback()
	var revision int64
	if err := tx.QueryRowContext(ctx, `SELECT revision FROM library_household WHERE id=$1 FOR UPDATE`, household).Scan(&revision); err != nil {
		return 0, fmt.Errorf("lock household revision: %w", err)
	}
	next := revision + 1
	moved := 0
	for _, id := range ids {
		result, err := tx.ExecContext(ctx, `UPDATE library_memberships SET media_kind=$3, mutation_revision=$4
WHERE household_id=$1 AND canonical_id=$2 AND media_kind=$5`, household, id, KindAnime, next, KindSeries)
		if err != nil {
			return 0, fmt.Errorf("file %s under anime: %w", id, err)
		}
		if n, _ := result.RowsAffected(); n > 0 {
			moved++
		}
	}
	if moved == 0 {
		return 0, nil
	}
	if _, err := tx.ExecContext(ctx, `UPDATE library_household SET revision=$2, updated_at=now() WHERE id=$1`, household, next); err != nil {
		return 0, fmt.Errorf("advance household revision: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("commit library transaction: %w", err)
	}
	return moved, nil
}
