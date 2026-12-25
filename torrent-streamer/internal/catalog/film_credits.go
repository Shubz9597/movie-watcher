package catalog

import (
	"context"
	"errors"
	"net/url"
	"strconv"
)

// AniList supplies no cast, crew or trailer here, and an anime series opens
// as its TMDb show, which has them. A film has no such show: its page stays
// the AniList entry, so these come from the same film on TMDb.

// filmFinder looks a film up by IMDb id and answers with its catalog id.
type filmFinder interface {
	Provider
	FilmByIMDb(ctx context.Context, imdb string) (string, error)
}

// startFilmCredits begins reading an anime film's TMDb page beside the
// title's own providers. The returned function waits for it; answered is
// false when TMDb could not be asked, so the answer is worth retrying soon.
func (s *Service) startFilmCredits(ctx context.Context, providerName, externalID string) func() (credits Title, answered bool) {
	none := func() (Title, bool) { return Title{}, true }
	number, err := strconv.Atoi(externalID)
	if providerName != "anilist" || err != nil {
		return none
	}
	entry, ok := s.animeMap().AniList(number)
	if !ok || entry.Type != "MOVIE" || (entry.TMDbMovie <= 0 && len(entry.IMDb) == 0) {
		return none
	}
	type reply struct {
		title    Title
		answered bool
	}
	done := make(chan reply, 1)
	go func() {
		id := ""
		if entry.TMDbMovie > 0 {
			id = "tmdb:movie:" + strconv.Itoa(entry.TMDbMovie)
		} else {
			// Some films carry a series' TMDb id in the list; IMDb's is right.
			found, err := s.filmByIMDb(ctx, entry.IMDb[0])
			if err != nil || found == "" {
				done <- reply{answered: err == nil}
				return
			}
			id = found
		}
		film := s.Detail(ctx, id)
		done <- reply{title: film.Title, answered: film.Found || film.NotFound}
	}()
	return func() (Title, bool) {
		select {
		case r := <-done:
			return r.title, r.answered
		case <-ctx.Done():
			return Title{}, false
		}
	}
}

// filmByIMDb returns "" when TMDb has no such film (or is not set up).
func (s *Service) filmByIMDb(ctx context.Context, imdb string) (string, error) {
	for _, provider := range s.providers {
		finder, ok := provider.(filmFinder)
		if !ok {
			continue
		}
		reply := s.fetchCached(ctx, finder.Name(), "film-by-imdb:"+imdb, func(callCtx context.Context) (any, error) {
			return finder.FilmByIMDb(callCtx, imdb)
		})
		if id, _ := reply.value.(string); id != "" {
			return id, nil
		}
		if errors.Is(reply.err, ErrNotFound) {
			return "", nil
		}
		return "", reply.err
	}
	return "", nil
}

// fillCredits adds only the people, trailer and tagline a title lacks: its
// name, artwork, dates and ids stay its own.
func fillCredits(into *Title, film Title) {
	mergeTitle(into, Title{
		Tagline: film.Tagline, Trailer: film.Trailer,
		Cast: film.Cast, Directors: film.Directors, Writers: film.Writers,
	})
}

// FilmByIMDb finds a film's TMDb id by its IMDb id.
func (p *TMDb) FilmByIMDb(ctx context.Context, imdb string) (string, error) {
	if !p.configured {
		return "", ErrNotFound
	}
	var payload struct {
		Movies []struct {
			ID int64 `json:"id"`
		} `json:"movie_results"`
	}
	endpoint := p.endpoint("/3/find/"+url.PathEscape(imdb), map[string]string{"external_source": "imdb_id"})
	if err := fetchJSON(ctx, p.http, endpoint, &payload); err != nil {
		return "", err
	}
	if len(payload.Movies) == 0 {
		return "", ErrNotFound
	}
	return "tmdb:movie:" + strconv.FormatInt(payload.Movies[0].ID, 10), nil
}
