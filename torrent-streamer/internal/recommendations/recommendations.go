// Package recommendations implements the bounded, deterministic household
// recommendation ranking (feature 002 M4.1,
// specs/002-mobile-shared-ui/contracts/recommendations-api.md):
// favourite titles are seeds; candidates from the existing catalog score the
// number of DISTINCT seeds sharing at least one provider-qualified normalized
// genre; deterministic ordering (score desc, provider popularity rank,
// canonical id); results cached at most 15 minutes keyed by household
// revision + candidate-cache version. No ML, embeddings, profiles, or new
// recommendation infrastructure.
package recommendations

import (
	"torrent-streamer/internal/profiles"

	"context"
	"fmt"
	"hash/fnv"
	"log"
	"math"
	"sort"
	"strings"
	"sync"
	"time"

	"torrent-streamer/internal/catalog"
	"torrent-streamer/internal/embeddings"
	"torrent-streamer/internal/library"
)

// Capability advertised through /v1/version ONLY when the complete
// recommendation service is wired (contract §Negotiation).
const Capability = "recommendations.basic.v1"

// LearningCapability: the server records seen cards and "not interested"
// (/v2/recommendations/seen, /feedback, /stats).
const LearningCapability = "recommendations.learning.v1"

// MaxLimit is the maximum number of recommendations returned (contract).
const MaxLimit = 20

// CandidatePoolVersion is the recommendation cache's candidate-pool version.
// It participates in the cache key alongside the household revision, so a
// changed candidate pool (provider inputs, ranking-relevant data shape)
// invalidates every cached result when this constant is bumped in the release
// that changes those inputs. It is deliberately a reviewed constant — not a
// hash — so cache churn is a deliberate release decision, not an accident.
const CandidatePoolVersion = 2

const (
	seedLimit      = 20
	candidateLimit = 200
	cacheTTL       = 15 * time.Minute
	// providerCallTimeout bounds each catalog/provider call made while
	// computing; the shared provider client allows 25s plus a retry.
	providerCallTimeout = 8 * time.Second
	// providerConcurrency bounds parallel provider calls per computation.
	providerConcurrency = 6
	reasonSeedGenre     = "seed_genre"
	reasonPopular       = "popular"
	// Per-seed "more like this" bounds: the first few usable favourites each
	// contribute one bounded similar-title page to the candidate pool.
	seedSimilarLimit = 20
	seedSimilarSeeds = 6
)

// SeedSimilarSource resolves per-seed "more like this" candidates (TMDb
// /recommendations) — the personalization layer on top of the global weekly
// trending pool.
type SeedSimilarSource interface {
	SeedSimilar(ctx context.Context, canonicalID string, limit int) ([]catalog.Title, error)
}

// SeedGenreSource resolves genre metadata for one seed canonical id (bounded:
// called at most once per seed per cache build).
type SeedGenreSource interface {
	SeedGenres(ctx context.Context, canonicalID string) ([]string, error)
}

// CandidateSource supplies the bounded popular-candidate pool WITH genres and
// in provider popularity order (rank = slice position).
type CandidateSource interface {
	Candidates(ctx context.Context) ([]catalog.Title, error)
}

// CatalogSeedGenres adapts the existing catalog service to seed-genre
// resolution (one bounded detail call per seed per cache build).
type CatalogSeedGenres struct {
	Catalog *catalog.Service
}

// SeedTitle returns the catalog display title for a seed. Progress signals
// otherwise carry the playback source name (a torrent release name), which
// must never appear in a recommendation reason.
func (a CatalogSeedGenres) SeedTitle(ctx context.Context, canonicalID string) (string, error) {
	result := a.Catalog.Detail(ctx, canonicalID)
	if !result.Found {
		return "", catalog.ErrNotFound
	}
	return result.Title.Title, nil
}

// SeedDetail returns the seed's catalog detail (genres, name, plot).
func (a CatalogSeedGenres) SeedDetail(ctx context.Context, canonicalID string) (catalog.Title, error) {
	result := a.Catalog.Detail(ctx, canonicalID)
	if !result.Found {
		return catalog.Title{}, catalog.ErrNotFound
	}
	return result.Title, nil
}

// SeedGenres returns the merged catalog genres for the seed title.
func (a CatalogSeedGenres) SeedGenres(ctx context.Context, canonicalID string) ([]string, error) {
	result := a.Catalog.Detail(ctx, canonicalID)
	if !result.Found {
		return nil, catalog.ErrNotFound
	}
	return result.Title.Genres, nil
}

// CatalogSeedSimilar adapts the TMDb provider to per-seed "more like this"
// candidate resolution.
type CatalogSeedSimilar struct {
	Provider catalog.SeedSimilarProvider
}

// SeedSimilar returns the similar-title page for one seed canonical id.
func (a CatalogSeedSimilar) SeedSimilar(ctx context.Context, canonicalID string, limit int) ([]catalog.Title, error) {
	return a.Provider.SeedSimilar(ctx, canonicalID, limit)
}

// TMDbCrossSimilar adapts TMDb crossover discovery (other media type, shared
// keywords and mapped genres) for tmdb: seeds; other namespaces have none.
type TMDbCrossSimilar struct {
	Provider *catalog.TMDb
}

func (a TMDbCrossSimilar) SeedSimilar(ctx context.Context, canonicalID string, limit int) ([]catalog.Title, error) {
	if !strings.HasPrefix(canonicalID, "tmdb:") {
		return nil, catalog.ErrNotFound
	}
	return a.Provider.CrossTypeSimilar(ctx, canonicalID, limit)
}

// AniListSeedSimilar adapts the AniList provider to per-seed "more like this"
// candidate resolution for anilist: seeds.
type AniListSeedSimilar struct {
	Provider catalog.SeedSimilarProvider
}

// SeedSimilar returns the similar-title page for one seed canonical id.
func (a AniListSeedSimilar) SeedSimilar(ctx context.Context, canonicalID string, limit int) ([]catalog.Title, error) {
	return a.Provider.SeedSimilar(ctx, canonicalID, limit)
}

// NamespaceSeedSimilar routes per-seed similar resolution by the canonical
// namespace: TMDb "more like this" for tmdb: seeds, AniList recommendations
// for anilist: seeds.
type NamespaceSeedSimilar struct {
	TMDb    SeedSimilarSource
	AniList SeedSimilarSource
}

// SeedSimilar dispatches; unknown namespaces yield no candidates (nil, nil).
func (n NamespaceSeedSimilar) SeedSimilar(ctx context.Context, canonicalID string, limit int) ([]catalog.Title, error) {
	switch {
	case strings.HasPrefix(canonicalID, "tmdb:"):
		if n.TMDb == nil {
			return nil, nil
		}
		return n.TMDb.SeedSimilar(ctx, canonicalID, limit)
	case strings.HasPrefix(canonicalID, "anilist:"):
		if n.AniList == nil {
			return nil, nil
		}
		return n.AniList.SeedSimilar(ctx, canonicalID, limit)
	default:
		return nil, nil
	}
}

// TasteSignal is one household taste signal (from internal/taste).
type TasteSignal struct {
	CanonicalID string
	Kind        string
	Label       string // favourited | watch-later | watched | started | downloaded | completed | opened
	Weight      float64
	Title       string
	At          time.Time // when it happened; zero = undated (no decay)
}

// TasteSource supplies the household-wide taste signals (favourites, Watch
// Later, watch progress, opened titles). Nil keeps the legacy favourites-only
// scoring.
type TasteSource interface {
	HouseholdSignals(ctx context.Context) ([]TasteSignal, error)
}

// CatalogCandidates adapts a catalog CandidateProvider (e.g. TMDb) to the
// bounded candidate pool.
type CatalogCandidates struct {
	Provider catalog.CandidateProvider
}

// Candidates returns up to the bounded candidate pool in popularity order.
func (a CatalogCandidates) Candidates(ctx context.Context) ([]catalog.Title, error) {
	return a.Provider.PopularCandidates(ctx, candidateLimit)
}

// Deps wires the recommendation service. Library must be the storage-backed
// library store; Candidates and SeedGenres come from the existing catalog
// providers.
type Deps struct {
	Library    LibrarySource
	Candidates CandidateSource
	SeedGenres SeedGenreSource
	// Optional per-seed personalization: when wired, the first few usable
	// favourites contribute their TMDb/AniList "more like this" titles to the
	// pool, ranked ahead of the global trending pool.
	SeedSimilar SeedSimilarSource
	// Optional crossover: titles of the OTHER media type sharing the seed's
	// themes (movies for a series, series for a movie), mixed into the
	// seed's own similar list.
	CrossSimilar SeedSimilarSource
	// Optional household taste signals (v2): when wired, scoring uses the
	// WEIGHTED taste profile (favourites + Watch Later + watch progress +
	// opened titles) instead of the legacy favourites-only binary points.
	Taste TasteSource
	// Optional learning (migration 019): what was shown and what came of it,
	// "not interested", and each profile's trained ranking.
	Feedback *Feedback
	// Optional content understanding: title embeddings from the local model
	// (nil or a down model server: ranked without them).
	Embeddings            Embedder
	CandidateCacheVersion int
	// Now overrides the clock (tests); defaults to time.Now.
	Now func() time.Time
}

// Embedder returns title embeddings (embeddings.Index).
type Embedder interface {
	Vectors(ctx context.Context, docs []embeddings.Doc) map[string][]float32
}

// SeedDetailSource returns a title's catalog detail (genres, name, plot) in
// one call; optional on SeedGenreSource.
type SeedDetailSource interface {
	SeedDetail(ctx context.Context, canonicalID string) (catalog.Title, error)
}

type LibrarySource interface {
	FavouriteSeeds(ctx context.Context, limit int) ([]library.Seed, error)
	ActiveMembershipIDs(ctx context.Context) (map[string]bool, error)
	Revision(ctx context.Context) (int64, error)
}

// Reason is the truthful human-readable justification for one item
// (contract §reason): code "seed_genre" grounds the text in the contributing
// seed; code "popular" marks zero-score filler / fallback picks.
type Reason struct {
	Code            string `json:"code"`
	Text            string `json:"text"`
	SeedCanonicalID string `json:"seedCanonicalId,omitempty"`
}

// Item is one recommendation card (contract response shape).
type Item struct {
	CanonicalID string            `json:"canonicalId"`
	Type        string            `json:"type"`
	Title       string            `json:"title"`
	Year        int               `json:"year,omitempty"`
	Artwork     map[string]string `json:"artwork,omitempty"`
	Reason      Reason            `json:"reason"`
}

// Result is the full ranked recommendation payload (handler slices by limit).
type Result struct {
	Revision    int64
	Fallback    bool
	Degraded    bool
	GeneratedAt time.Time
	Items       []Item
	// features: each item's ranking inputs, recorded when its card is seen.
	features map[string]Features
}

type cacheEntry struct {
	result      Result
	computedAt  time.Time
	candidateVn int
	// taste: the profile's taste when computed (tasteFingerprint); a
	// changed taste recomputes before the 15 minutes are up.
	taste string
}

// Service computes and caches household recommendations.
type Service struct {
	library      LibrarySource
	candidates   CandidateSource
	seedGenres   SeedGenreSource
	seedSimilar  SeedSimilarSource
	crossSimilar SeedSimilarSource
	taste        TasteSource
	feedback     *Feedback
	embed        Embedder
	candidateVn  int
	now          func() time.Time

	modelMu sync.Mutex
	models  map[string]modelEntry // per profile, read from rec_models

	mu sync.Mutex
	// Per profile (internal/profiles): each viewer's recommendations come
	// from their own library, progress and visits.
	cache      map[string]*cacheEntry
	stale      map[string]*cacheEntry // last computed result, served degraded when providers fail
	refreshing map[string]bool        // a background recompute is running
	refreshWG  sync.WaitGroup

	// Last successful "more like this" list per seed: a transient provider
	// failure must not silently drop that title from recommendations.
	similarMu   sync.Mutex
	lastSimilar map[string][]catalog.Title
}

// mixCross interleaves crossover titles into a seed's same-type list: two
// same-type picks, then one crossover, so both appear near the top.
func mixCross(same, cross []catalog.Title) []catalog.Title {
	if len(cross) == 0 {
		return same
	}
	mixed := make([]catalog.Title, 0, len(same)+len(cross))
	for i, j := 0, 0; i < len(same) || j < len(cross); {
		for k := 0; k < 2 && i < len(same); k++ {
			mixed = append(mixed, same[i])
			i++
		}
		if j < len(cross) {
			mixed = append(mixed, cross[j])
			j++
		}
	}
	return mixed
}

// similarFor returns the seed's similar titles, falling back to the last
// successful list when the provider call fails.
func (s *Service) similarFor(ctx context.Context, source SeedSimilarSource, cacheKey, seedID string) ([]catalog.Title, error) {
	similar, err := source.SeedSimilar(ctx, seedID, seedSimilarLimit)
	s.similarMu.Lock()
	defer s.similarMu.Unlock()
	key := cacheKey + "\x00" + seedID
	if err != nil {
		if last, ok := s.lastSimilar[key]; ok {
			return last, nil
		}
		return nil, err
	}
	if s.lastSimilar == nil {
		s.lastSimilar = map[string][]catalog.Title{}
	}
	s.lastSimilar[key] = similar
	return similar, nil
}

// New wires the service; nil Candidates or Library keeps the capability
// unadvertised at the composition root.
func New(deps Deps) *Service {
	now := deps.Now
	if now == nil {
		now = time.Now
	}
	return &Service{
		library:      deps.Library,
		candidates:   deps.Candidates,
		seedGenres:   deps.SeedGenres,
		seedSimilar:  deps.SeedSimilar,
		crossSimilar: deps.CrossSimilar,
		taste:        deps.Taste,
		feedback:     deps.Feedback,
		embed:        deps.Embeddings,
		candidateVn:  deps.CandidateCacheVersion,
		now:          now,
	}
}

// Recommend returns the deterministic ranked list. The cached result is used
// while the household revision and candidate-cache version are unchanged and
// the entry is younger than 15 minutes; a candidate-source failure serves the
// last computed result truthfully degraded (never blocks Home).
func (s *Service) Recommend(ctx context.Context) (Result, error) {
	revision, err := s.library.Revision(ctx)
	if err != nil {
		return Result{}, fmt.Errorf("read household revision: %w", err)
	}
	profile := profiles.From(ctx)
	taste := s.tasteFingerprint(ctx)
	s.mu.Lock()
	cached := s.cache[profile.ID]
	s.mu.Unlock()
	if cached != nil && cached.candidateVn == s.candidateVn && cached.result.Revision == revision &&
		cached.taste == taste && s.now().Sub(cached.computedAt) < cacheTTL {
		return cached.result, nil
	}
	// Stale-while-revalidate: once anything was computed, Home gets it at
	// once and the recompute (dozens of provider calls) runs in the
	// background. Only the very first computation is waited on.
	s.mu.Lock()
	stale := s.stale[profile.ID]
	s.mu.Unlock()
	if stale != nil && stale.candidateVn == s.candidateVn {
		s.refreshInBackground(profile, revision)
		return stale.result, nil
	}

	result, err := s.compute(ctx, revision)
	if err != nil {
		// Provider/library failure must never block Home: serve the last
		// computed result truthfully degraded.
		s.mu.Lock()
		stale := s.stale[profile.ID]
		s.mu.Unlock()
		if stale != nil {
			degraded := stale.result
			degraded.Degraded = true
			return degraded, nil
		}
		return Result{Revision: revision, Degraded: true, GeneratedAt: s.now(), Items: []Item{}}, nil
	}

	entry := &cacheEntry{result: result, computedAt: s.now(), candidateVn: s.candidateVn, taste: taste}
	s.install(profile.ID, entry)
	return result, nil
}

// tasteFingerprint names what the profile's recommendations are built from:
// every title it favourited, saved, started, watched or downloaded (not
// visits, and not positions within a title, which change all through
// playback). Starting or finishing something changes it.
func (s *Service) tasteFingerprint(ctx context.Context) string {
	if s.taste == nil {
		return ""
	}
	signals, err := s.taste.HouseholdSignals(ctx)
	if err != nil {
		return ""
	}
	keys := make([]string, 0, len(signals))
	for _, signal := range signals {
		if signal.Label != "opened" {
			keys = append(keys, signal.CanonicalID+"\x00"+signal.Label)
		}
	}
	if s.feedback != nil {
		if rejections, err := s.feedback.Rejections(ctx, profiles.From(ctx).ID); err == nil {
			for _, rejection := range rejections {
				keys = append(keys, rejection.ID+"\x00not-interested")
			}
		}
	}
	sort.Strings(keys)
	hash := fnv.New64a()
	for _, key := range keys {
		_, _ = hash.Write([]byte(key + "\n"))
	}
	return fmt.Sprintf("%x", hash.Sum64())
}

// RefreshLoop keeps recommendations current: every interval, each profile
// whose taste changed since its last result (it started, finished or saved
// something) is recomputed in the background, so the next Home load already
// shows it. Profiles nobody has loaded recommendations for are skipped.
func (s *Service) RefreshLoop(ctx context.Context, list func(context.Context) []profiles.Profile, interval time.Duration) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
		for _, profile := range list(ctx) {
			profileCtx := profiles.WithProfile(ctx, profile)
			s.mu.Lock()
			cached := s.cache[profile.ID]
			s.mu.Unlock()
			if cached == nil || cached.taste == s.tasteFingerprint(profileCtx) {
				continue
			}
			if revision, err := s.library.Revision(profileCtx); err == nil {
				s.refreshInBackground(profile, revision)
			}
		}
	}
}

func (s *Service) install(profileID string, entry *cacheEntry) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cache == nil {
		s.cache, s.stale = map[string]*cacheEntry{}, map[string]*cacheEntry{}
	}
	s.cache[profileID] = entry
	s.stale[profileID] = entry
}

// refreshInBackground recomputes once at a time and installs the result.
func (s *Service) refreshInBackground(profile profiles.Profile, revision int64) {
	s.mu.Lock()
	if s.refreshing[profile.ID] {
		s.mu.Unlock()
		return
	}
	if s.refreshing == nil {
		s.refreshing = map[string]bool{}
	}
	s.refreshing[profile.ID] = true
	s.refreshWG.Add(1)
	s.mu.Unlock()
	go func() {
		defer s.refreshWG.Done()
		defer func() {
			s.mu.Lock()
			delete(s.refreshing, profile.ID)
			s.mu.Unlock()
		}()
		ctx, cancel := context.WithTimeout(profiles.WithProfile(context.Background(), profile), 2*time.Minute)
		defer cancel()
		taste := s.tasteFingerprint(ctx)
		result, err := s.compute(ctx, revision)
		if err != nil {
			log.Printf("[recommendations] background refresh failed: %v", err)
			return
		}
		s.install(profile.ID, &cacheEntry{result: result, computedAt: s.now(), candidateVn: s.candidateVn, taste: taste})
	}()
}

// Warm computes the first result in the background so the first Home load
// after a server start does not wait for it.
func (s *Service) Warm() {
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
		defer cancel()
		if _, err := s.Recommend(ctx); err != nil {
			log.Printf("[recommendations] warm-up failed: %v", err)
		}
	}()
}

// compute builds one ranked result against the given revision.
func (s *Service) compute(ctx context.Context, revision int64) (Result, error) {
	// Nobody opened these titles: their lookups never take the connection
	// slots of pages people are waiting on.
	ctx = catalog.WithBackground(ctx)
	if s.taste != nil {
		return s.computeFromTaste(ctx, revision)
	}
	return s.computeFromFavourites(ctx, revision)
}

func (s *Service) computeFromFavourites(ctx context.Context, revision int64) (Result, error) {
	seeds, err := s.library.FavouriteSeeds(ctx, seedLimit)
	if err != nil {
		return Result{}, fmt.Errorf("read favourite seeds: %w", err)
	}
	excluded, err := s.library.ActiveMembershipIDs(ctx)
	if err != nil {
		return Result{}, fmt.Errorf("read active memberships: %w", err)
	}

	// Seed genre keys: provider-qualified normalized genres (contract §1).
	type seedInfo struct {
		id    string
		title string
		keys  map[string]bool
	}
	usableSeeds := make([]seedInfo, 0, len(seeds))
	for _, seed := range seeds {
		genres, err := s.seedGenres.SeedGenres(ctx, seed.CanonicalID)
		if err != nil || len(genres) == 0 {
			continue // no usable genre metadata: contributes nothing, still excluded
		}
		namespace := seedNamespace(seed.CanonicalID)
		keys := make(map[string]bool, len(genres))
		for _, genre := range genres {
			key := genreKey(namespace, genre)
			if key != "" {
				keys[key] = true
			}
		}
		if len(keys) > 0 {
			usableSeeds = append(usableSeeds, seedInfo{id: seed.CanonicalID, title: seed.Title, keys: keys})
		}
	}

	// Candidate pool: per-seed "more like this" titles FIRST (the
	// personalization layer — genuinely derived from this household's
	// favourites), then the global weekly trending pool. Rank = pool order,
	// so similar titles win ties against trending filler. Failures are
	// bounded and non-fatal: a failing seed simply contributes nothing.
	pool := make([]catalog.Title, 0, candidateLimit)
	if s.seedSimilar != nil {
		for i, seed := range usableSeeds {
			if i >= seedSimilarSeeds {
				break
			}
			similar, err := s.seedSimilar.SeedSimilar(ctx, seed.id, seedSimilarLimit)
			if err != nil {
				continue
			}
			pool = append(pool, similar...)
		}
	}
	trending, err := s.candidates.Candidates(ctx)
	if err != nil {
		return Result{}, fmt.Errorf("read candidate pool: %w", err)
	}
	pool = append(pool, trending...)

	// Deduplicate candidates by canonical id, apply exclusions, and score.
	seen := map[string]bool{}
	type scored struct {
		title      catalog.Title
		rank       int
		score      int
		reasonSeed *seedInfo
	}
	scored_ := make([]scored, 0, len(pool))
	for rank, candidate := range pool {
		if seen[candidate.ID] {
			continue // duplicate candidates deduplicate by canonical id
		}
		seen[candidate.ID] = true
		if excluded[candidate.ID] {
			continue // current favourites AND watch-later titles are excluded
		}
		namespace := seedNamespace(candidate.ID)
		candidateKeys := make(map[string]bool, len(candidate.Genres))
		for _, genre := range candidate.Genres {
			if key := genreKey(namespace, genre); key != "" {
				candidateKeys[key] = true
			}
		}
		score := 0
		var reasonSeed *seedInfo
		for i := range usableSeeds {
			// ONE seed contributes AT MOST ONE point, no matter how many
			// genres overlap; seeds are in most-recent-first order, so the
			// first contributor is the most recent one.
			shared := false
			for key := range usableSeeds[i].keys {
				if candidateKeys[key] {
					shared = true
					break
				}
			}
			if shared {
				score++
				if reasonSeed == nil {
					reasonSeed = &usableSeeds[i]
				}
			}
		}
		scored_ = append(scored_, scored{title: candidate, rank: rank, score: score, reasonSeed: reasonSeed})
	}

	// Deterministic ordering: score desc, provider popularity rank, canonical id.
	sort.SliceStable(scored_, func(i, j int) bool {
		if scored_[i].score != scored_[j].score {
			return scored_[i].score > scored_[j].score
		}
		if scored_[i].rank != scored_[j].rank {
			return scored_[i].rank < scored_[j].rank
		}
		return scored_[i].title.ID < scored_[j].title.ID
	})

	fallback := len(usableSeeds) == 0
	items := make([]Item, 0, len(scored_))
	for _, entry := range scored_ {
		item := Item{
			CanonicalID: entry.title.ID,
			Type:        string(entry.title.Type),
			Title:       entry.title.Title,
			Year:        entry.title.Year,
			Artwork:     entry.title.Artwork,
			Reason:      Reason{Code: reasonPopular, Text: "Popular pick"},
		}
		if !fallback && entry.reasonSeed != nil {
			item.Reason = Reason{
				Code:            reasonSeedGenre,
				Text:            fmt.Sprintf("Because you favourited %s", entry.reasonSeed.title),
				SeedCanonicalID: entry.reasonSeed.id,
			}
		}
		items = append(items, item)
	}
	return Result{Revision: revision, Fallback: fallback, GeneratedAt: s.now(), Items: items}, nil
}

// computeFromTaste is the v2 weighted-scoring path driven by the household
// taste profile (favourites + Watch Later + watch progress + opened titles).
// Candidates (per-seed "more like this" first, then the weekly trending pool)
// score against the WEIGHTED genre map; reasons stay truthful per the
// highest-weight contributing signal. Completed titles join the exclusion
// set. Falls back to the legacy favourites-only path when the profile is
// unreadable.
func (s *Service) computeFromTaste(ctx context.Context, revision int64) (Result, error) {
	signals, err := s.taste.HouseholdSignals(ctx)
	if err != nil {
		if ctx.Err() != nil {
			return Result{}, ctx.Err()
		}
		result, fallbackErr := s.computeFromFavourites(ctx, revision)
		result.Degraded = true
		return result, fallbackErr
	}

	// Deduplicate signals per canonical id (max weight wins: a favourited
	// title that is also in Watch Later or was started contributes once).
	type signalInfo struct {
		id     string
		kind   string
		title  string
		label  string
		weight float64
		at     time.Time
		// negative: dropped or rejected; counts against similar titles.
		negative bool
		// From the catalog detail: what the title is described by (the same
		// text as when it is a candidate, so it is embedded once).
		overview string
		year     int
		ttype    string
		genres   []string
	}
	best := map[string]signalInfo{}
	var completed []string
	dropped := map[string]TasteSignal{}
	for _, signal := range signals {
		if signal.CanonicalID == "" || signal.Label == "" {
			continue
		}
		if signal.Label == "completed" {
			completed = append(completed, signal.CanonicalID)
			continue
		}
		if signal.Label == "dropped" {
			dropped[signal.CanonicalID] = signal
			continue
		}
		base := signal.Weight
		if signal.Label == "started" && watchingNow(s.now(), signal.At) {
			// Being watched these days: what the viewer is into now, nearly
			// as telling as a finished show.
			base = max(base, watchingNowWeight)
		}
		weight := base * recencyFactor(s.now(), signal.At)
		current, exists := best[signal.CanonicalID]
		if !exists || weight > current.weight {
			best[signal.CanonicalID] = signalInfo{
				id: signal.CanonicalID, kind: signal.Kind, title: signal.Title,
				label: signal.Label, weight: weight, at: signal.At,
			}
		}
	}
	// A dropped show (started, under half watched, left for weeks) is not
	// taste, whatever else it got (a download), unless it is a favourite.
	for id, signal := range dropped {
		if current, ok := best[id]; ok && current.label == "favourited" {
			continue
		}
		best[id] = signalInfo{id: id, kind: signal.Kind, title: signal.Title, label: "dropped", at: signal.At, negative: true}
	}
	profileID := profiles.From(ctx).ID
	rejections, _ := s.feedback.Rejections(ctx, profileID)
	for _, rejection := range rejections {
		if _, ok := best[rejection.ID]; !ok {
			best[rejection.ID] = signalInfo{id: rejection.ID, title: rejection.Title, label: "not-interested", negative: true}
		}
	}
	positiveCount := 0
	for _, signal := range best {
		if !signal.negative {
			positiveCount++
		}
	}
	if positiveCount == 0 {
		return Result{Revision: revision, Fallback: true, GeneratedAt: s.now(), Items: []Item{}}, nil
	}

	// Genre keys per signal title (one bounded detail call per unique id per
	// cache build — favourites/watch-later ids already resolve this way).
	type signalInfoWithKeys struct {
		signalInfo
		keys map[string]bool
	}
	// Each title needs its genres and display title (catalog detail calls);
	// resolve them concurrently, each call bounded so one hung provider
	// request cannot stall Home.
	signalList := make([]signalInfo, 0, len(best))
	for _, signal := range best {
		signalList = append(signalList, signal)
	}
	sort.Slice(signalList, func(i, j int) bool { return signalList[i].id < signalList[j].id })
	resolved := make([]signalInfoWithKeys, len(signalList))
	forEachBounded(len(signalList), func(index int) {
		signal := signalList[index]
		callCtx, cancel := context.WithTimeout(ctx, providerCallTimeout)
		defer cancel()
		keys := map[string]bool{}
		var genres []string
		var err error
		if detailed, ok := s.seedGenres.(SeedDetailSource); ok {
			var title catalog.Title
			if title, err = detailed.SeedDetail(callCtx, signal.id); err == nil {
				genres = title.Genres
				signal.overview, signal.year = title.Overview, title.Year
				signal.ttype, signal.genres = string(title.Type), title.Genres
				if strings.TrimSpace(title.Title) != "" {
					signal.title = title.Title
				}
				if signal.kind == "" {
					signal.kind = string(title.Type)
				}
			}
		} else {
			genres, err = s.seedGenres.SeedGenres(callCtx, signal.id)
		}
		if err == nil {
			namespace := seedNamespace(signal.id)
			for _, genre := range genres {
				if key := genreKey(namespace, genre); key != "" {
					keys[key] = true
				}
			}
		}
		if len(keys) == 0 && !signal.negative {
			// Genres only drive overlap scoring; the title still contributes
			// its "more like this" lists (a flaky detail lookup must not drop
			// a household title from recommendations).
			log.Printf("[recommendations] genres for %s unavailable; using its similar lists only: %v", signal.id, err)
		}
		if _, detailed := s.seedGenres.(SeedDetailSource); detailed {
			// The title came with the detail.
		} else if titled, ok := s.seedGenres.(interface {
			SeedTitle(ctx context.Context, canonicalID string) (string, error)
		}); ok {
			if title, err := titled.SeedTitle(callCtx, signal.id); err == nil && strings.TrimSpace(title) != "" {
				signal.title = title
			}
		}
		resolved[index] = signalInfoWithKeys{signalInfo: signal, keys: keys}
	})
	// From here the profile's taste is its positive titles; negatives only
	// count against what resembles them.
	var negatives []signalInfoWithKeys
	{
		positives := resolved[:0:0]
		for _, signal := range resolved {
			if signal.negative {
				negatives = append(negatives, signal)
			} else {
				positives = append(positives, signal)
			}
		}
		resolved = positives
	}
	if len(resolved) == 0 {
		return Result{Revision: revision, Fallback: true, GeneratedAt: s.now(), Items: []Item{}}, nil
	}

	// Weighted genre map for scoring: one genre accumulates the weights of
	// every signal that shares it (a genre favourited AND watched weighs
	// more than one merely visited).
	weightOf := map[string]float64{}
	for _, signal := range resolved {
		for key := range signal.keys {
			weightOf[key] += signal.weight
		}
	}

	// Candidate pool: per-seed "more like this" for the strongest signals
	// FIRST (genuinely personal), then the global weekly trending pool.
	pool := make([]catalog.Title, 0, candidateLimit)
	// seedsFor lists every signal whose "more like this" lists contain a
	// candidate — its truthful reason, not whichever signal weighs most among
	// shared genres. A title
	// that several of the household's titles point at is a consensus pick
	// about the household as a whole, not one title's provider list.
	seedsFor := map[string][]*signalInfoWithKeys{}
	// crossFor: titles of the other media type that merely share a seed's
	// genres (TMDb crossover discovery). They support a pick weakly and never
	// make it a consensus: two anime both "sharing genres" with The Lion
	// King said nothing about either (seen 2026-11-10).
	crossFor := map[string][]*signalInfoWithKeys{}
	if s.seedSimilar != nil {
		ordered := seedOrder(resolved, func(r signalInfoWithKeys) (float64, time.Time) { return r.weight, r.at }, s.now())
		// Fetch every seed's lists concurrently, then merge in weight order.
		seedCount := min(len(ordered), seedSimilarSeeds)
		sameLists := make([][]catalog.Title, seedCount)
		crossLists := make([][]catalog.Title, seedCount)
		forEachBounded(seedCount, func(i int) {
			callCtx, cancel := context.WithTimeout(ctx, providerCallTimeout)
			defer cancel()
			similar, err := s.similarFor(callCtx, s.seedSimilar, "same", ordered[i].id)
			if err != nil {
				log.Printf("[recommendations] similar titles for %s unavailable: %v", ordered[i].id, err)
			}
			sameLists[i] = similar
			if s.crossSimilar != nil {
				if cross, crossErr := s.similarFor(callCtx, s.crossSimilar, "cross", ordered[i].id); crossErr == nil {
					crossLists[i] = cross
				}
			}
		})
		credit := func(into map[string][]*signalInfoWithKeys, list []catalog.Title, seed *signalInfoWithKeys) {
			for _, candidate := range list {
				listed := false
				for _, existing := range into[candidate.ID] {
					if existing.id == seed.id {
						listed = true
						break
					}
				}
				if !listed {
					into[candidate.ID] = append(into[candidate.ID], seed)
				}
			}
		}
		for i := 0; i < seedCount; i++ {
			credit(seedsFor, sameLists[i], &ordered[i])
			credit(crossFor, crossLists[i], &ordered[i])
			pool = append(pool, mixCross(sameLists[i], crossLists[i])...)
		}
	}
	trending, err := s.candidates.Candidates(ctx)
	if err != nil {
		return Result{}, fmt.Errorf("read candidate pool: %w", err)
	}
	pool = append(pool, trending...)
	trendingRank := map[string]int{}
	for i, title := range trending {
		if _, ok := trendingRank[title.ID]; !ok {
			trendingRank[title.ID] = i
		}
	}

	excluded := map[string]bool{}
	for _, id := range completed {
		excluded[id] = true
	}
	for _, rejection := range rejections {
		excluded[rejection.ID] = true
	}
	impressions, _ := s.feedback.Impressions(ctx, profileID)
	model := s.modelFor(ctx, profileID)

	// Content: embeddings of the profile's titles, what it turned down, and
	// every candidate (the local model; missing ones are simply absent).
	vectors := map[string][]float32{}
	if s.embed != nil {
		docs := make([]embeddings.Doc, 0, len(resolved)+len(negatives)+len(pool))
		for _, list := range [][]signalInfoWithKeys{resolved, negatives} {
			for _, signal := range list {
				if signal.overview != "" && signal.title != signal.id {
					docs = append(docs, embeddings.Doc{ID: signal.id, Text: embeddings.Text(signal.title, signal.year, signal.ttype, signal.genres, signal.overview)})
				}
			}
		}
		listed := map[string]bool{}
		for _, doc := range docs {
			listed[doc.ID] = true // a profile title is described once
		}
		for _, title := range pool {
			if listed[title.ID] || excluded[title.ID] || title.Overview == "" {
				continue
			}
			listed[title.ID] = true
			docs = append(docs, embeddings.Doc{ID: title.ID, Text: embeddings.Text(title.Title, title.Year, string(title.Type), title.Genres, title.Overview)})
		}
		embedCtx, cancel := context.WithTimeout(ctx, embedTimeout)
		vectors = s.embed.Vectors(embedCtx, docs)
		cancel()
	}
	var heaviest, tasteWeight float64
	for _, signal := range resolved {
		heaviest = max(heaviest, signal.weight)
		tasteWeight += signal.weight
	}

	// Score: features per candidate, ranked by the profile's model (the
	// hand-set prior until it has learned enough).
	seen := map[string]bool{}
	type scored struct {
		title      catalog.Title
		rank       int
		score      float64
		reasonSeed *signalInfoWithKeys
		alsoSeed   *signalInfoWithKeys // second supporting title (consensus picks)
		supported  bool                // listed by (or, in content, close to) a profile title
		explore    bool                // exploration slot (not tied to one title)
		features   Features
	}
	scored_ := make([]scored, 0, len(pool))
	for rank, candidate := range pool {
		if seen[candidate.ID] {
			continue
		}
		seen[candidate.ID] = true
		if excluded[candidate.ID] {
			continue
		}
		impression := impressions[candidate.ID]
		ignored := 0
		if !impression.Opened {
			ignored = max(0, impression.Views-1)
		}
		// Shown this often and never opened: it rests for a while.
		if ignored >= restAfterViews-1 && s.now().Sub(impression.LastAt) < restFor {
			continue
		}
		features := Features{}
		namespace := seedNamespace(candidate.ID)
		var genreWeight float64
		var reasonSeed *signalInfoWithKeys
		for i := range resolved {
			signal := &resolved[i]
			shared := false
			for _, genre := range candidate.Genres {
				if key := genreKey(namespace, genre); key != "" && signal.keys[key] {
					shared = true
					break
				}
			}
			if shared {
				genreWeight += signal.weight
				if reasonSeed == nil || signal.weight > reasonSeed.weight {
					reasonSeed = signal
				}
			}
		}
		if tasteWeight > 0 {
			features["genre"] = genreWeight / tasteWeight
		}
		// "More like this" support from each listing title outranks genre
		// overlap alone, and accumulates across titles (consensus).
		var alsoSeed *signalInfoWithKeys
		listedBy := false
		if supporters := seedsFor[candidate.ID]; len(supporters) > 0 {
			ranked := append([]*signalInfoWithKeys(nil), supporters...)
			sort.SliceStable(ranked, func(i, j int) bool { return ranked[i].weight > ranked[j].weight })
			for _, seed := range ranked {
				features["seed"] += seed.weight
			}
			features["seedTop"] = ranked[0].weight
			features["consensus"] = float64(len(ranked) - 1)
			reasonSeed = ranked[0]
			if len(ranked) > 1 {
				alsoSeed = ranked[1]
			}
			listedBy = true
		} else if crossers := crossFor[candidate.ID]; len(crossers) > 0 {
			strongest := crossers[0]
			for _, seed := range crossers[1:] {
				if seed.weight > strongest.weight {
					strongest = seed
				}
			}
			features["cross"] = strongest.weight * crossSupport
			reasonSeed = strongest
			listedBy = true
		}
		// Content: how close it is to the profile's titles (the nearest one,
		// a little in favour of heavier ones) and to what it turned down.
		var closeTo *signalInfoWithKeys
		if vector := vectors[candidate.ID]; vector != nil {
			bestSim := -1.0
			for i := range resolved {
				other := vectors[resolved[i].id]
				if other == nil || resolved[i].id == candidate.ID {
					continue // a title is never its own reason
				}
				sim := embeddings.Cosine(vector, other) * (0.85 + 0.15*resolved[i].weight/max(heaviest, 1e-9))
				if sim > bestSim {
					bestSim, closeTo = sim, &resolved[i]
				}
			}
			if closeTo != nil {
				features["sim"] = 10 * (bestSim - simBaseline)
			}
			worst := -1.0
			for i := range negatives {
				if other := vectors[negatives[i].id]; other != nil {
					worst = max(worst, embeddings.Cosine(vector, other))
				}
			}
			if worst > negBaseline {
				features["neg"] = 10 * (worst - negBaseline)
			}
		}
		similar := closeTo != nil && features["sim"] >= simSupport
		if !listedBy && similar {
			// Nobody's list mentions it, but it plainly resembles one of the
			// profile's titles: that title is its reason.
			reasonSeed = closeTo
		}
		if r, ok := trendingRank[candidate.ID]; ok && len(trending) > 0 {
			features["popular"] = 1 - float64(r)/float64(len(trending))
		}
		if candidate.Year >= s.now().Year()-1 {
			features["fresh"] = 1
		}
		features["views"] = math.Log1p(float64(ignored))
		supported := listedBy || similar
		if !supported {
			features["explore"] = 1
		}
		features["prior"] = priorScore(features)
		// Daily variety: a small, date-seeded jitter reorders near-equal
		// picks each day without overturning clear preferences.
		score := model.Score(features) + dailyJitter(s.now(), candidate.ID)*0.3
		scored_ = append(scored_, scored{title: candidate, rank: rank, score: score, reasonSeed: reasonSeed, alsoSeed: alsoSeed, supported: supported, features: features})
	}

	// Deterministic ordering: score desc, provider popularity rank, canonical id.
	sort.SliceStable(scored_, func(i, j int) bool {
		if scored_[i].score != scored_[j].score {
			return scored_[i].score > scored_[j].score
		}
		if scored_[i].rank != scored_[j].rank {
			return scored_[i].rank < scored_[j].rank
		}
		return scored_[i].title.ID < scored_[j].title.ID
	})

	// Diversity: rotate between the shows behind the recommendations so one
	// heavy signal (e.g. a Watch Later title) cannot crowd out the rest;
	// each show's own candidates keep their score order, popular picks last.
	{
		groups := map[string][]scored{}
		order := []string{}
		var explore []scored
		for _, entry := range scored_ {
			switch {
			case entry.supported && entry.reasonSeed != nil:
				// Consensus picks too: they lead their show's turn when
				// their score earns it, not ahead of everything.
				key := entry.reasonSeed.id
				if _, seen := groups[key]; !seen {
					order = append(order, key)
				}
				groups[key] = append(groups[key], entry)
			default:
				// Not listed by any household title: exploration pool,
				// already ordered by profile genre affinity, then popularity.
				entry.explore = true
				explore = append(explore, entry)
			}
		}
		// Rotation: every 6 hours each title leads with a different one of
		// its best matches (and the exploration picks shift too), so the row
		// changes through the day while staying about the same titles.
		// Only near-ties take turns: a clearly better match keeps the lead.
		closeToTop := func(list []scored) int {
			depth := 0
			for depth < len(list) && depth < rotateDepth && list[depth].score >= list[0].score-rotateMargin {
				depth++
			}
			return depth
		}
		for _, key := range order {
			depth := closeToTop(groups[key])
			groups[key] = rotateHead(groups[key], rotationOffset(s.now(), key, depth), depth)
		}
		depth := closeToTop(explore)
		explore = rotateHead(explore, rotationOffset(s.now(), "explore", depth), depth)
		// Titles take turns (the best-scoring first), with one exploration
		// pick after every four.
		interleaved := make([]scored, 0, len(scored_))
		sinceExplore := 0
		for progress := true; progress; {
			progress = false
			for _, key := range order {
				if len(groups[key]) == 0 {
					continue
				}
				interleaved = append(interleaved, groups[key][0])
				groups[key] = groups[key][1:]
				progress = true
				sinceExplore++
				if sinceExplore >= exploreEvery && len(explore) > 0 {
					interleaved = append(interleaved, explore[0])
					explore = explore[1:]
					sinceExplore = 0
				}
			}
		}
		scored_ = append(interleaved, explore...)
	}

	reasonText := map[string]func(string) string{
		"favourited":  func(t string) string { return fmt.Sprintf("Because you favourited %s", t) },
		"watched":     func(t string) string { return fmt.Sprintf("Because you watched %s", t) },
		"watch-later": func(t string) string { return fmt.Sprintf("Because %s is in your Watch Later", t) },
		"started":     func(t string) string { return fmt.Sprintf("Because you started %s", t) },
		"downloaded":  func(t string) string { return fmt.Sprintf("Because you downloaded %s", t) },
		"opened":      func(t string) string { return fmt.Sprintf("Because you opened %s", t) },
	}
	items := make([]Item, 0, len(scored_))
	featuresOf := make(map[string]Features, len(scored_))
	for _, entry := range scored_ {
		featuresOf[entry.title.ID] = entry.features
		item := Item{
			CanonicalID: entry.title.ID,
			Type:        string(entry.title.Type),
			Title:       entry.title.Title,
			Year:        entry.title.Year,
			Artwork:     entry.title.Artwork,
			Reason:      Reason{Code: reasonPopular, Text: "Popular pick"},
		}
		if entry.explore {
			// Exploration: well-regarded outside the household's own lists.
			item.Reason = Reason{Code: reasonPopular, Text: "Something different"}
		} else if entry.reasonSeed != nil {
			primary := shortTitle(entry.reasonSeed.title)
			text := reasonText[entry.reasonSeed.label](primary)
			if entry.alsoSeed != nil && entry.alsoSeed.title != entry.alsoSeed.id {
				if other := shortTitle(entry.alsoSeed.title); !strings.EqualFold(other, primary) {
					text = fmt.Sprintf("Because you like %s and %s", primary, other)
				} else {
					text = fmt.Sprintf("Because you like %s", primary) // same franchise
				}
			}
			// An unresolved title is only an id: never show it to people.
			if entry.reasonSeed.title == entry.reasonSeed.id {
				text = "Picked for you"
			}
			item.Reason = Reason{
				Code:            reasonSeedGenre,
				Text:            text,
				SeedCanonicalID: entry.reasonSeed.id,
			}
		}
		items = append(items, item)
	}
	return Result{Revision: revision, Fallback: false, GeneratedAt: s.now(), Items: items, features: featuresOf}, nil
}

// seedNamespace extracts the provider namespace from a canonical id
// ("tmdb:tv:123" → "tmdb") for the provider-qualified genre key.
func seedNamespace(canonicalID string) string {
	if idx := strings.Index(canonicalID, ":"); idx > 0 {
		return canonicalID[:idx]
	}
	return canonicalID
}

// genreKey builds the provider-qualified normalized genre key. An empty
// normalized genre yields no key.
func genreKey(namespace, genre string) string {
	normalized := strings.Join(strings.Fields(strings.ToLower(genre)), " ")
	if normalized == "" {
		return ""
	}
	return namespace + ":" + normalized
}

// exploreEvery places one exploration pick after this many personal picks.
const exploreEvery = 4

// recencyFactor decays a signal's weight with age: half every 21 days,
// never below recencyFloor (old favourites still count). With 60 days a show
// binged a month ago kept outweighing what was being watched now
// (2026-11-10). Undated signals keep full weight.
func recencyFactor(now, at time.Time) float64 {
	if at.IsZero() || !at.Before(now) {
		return 1
	}
	days := now.Sub(at).Hours() / 24
	factor := math.Pow(0.5, days/recencyHalfLifeDays)
	if factor < recencyFloor {
		return recencyFloor
	}
	return factor
}

const (
	recencyHalfLifeDays = 21
	recencyFloor        = 0.15
	// watchingNowWeight: a title started within watchingNowWindow weighs at
	// least this (started otherwise weighs 2).
	watchingNowWeight = 4
	watchingNowWindow = 14 * 24 * time.Hour
	// crossSupport: the share of a seed's weight a genre-sharing title of
	// the other media type earns.
	crossSupport = 0.5
	// recentSeeds of the "more like this" seeds are kept for the most
	// recent titles, whatever their weight.
	recentSeeds = 2
	// Content similarity (cosine of embeddings): simBaseline is about where
	// unrelated titles sit; a candidate this far above it (sim feature) is
	// close enough to name the title it resembles as its reason.
	simBaseline = 0.5
	simSupport  = 1.2
	// negBaseline: closer than this to a dropped or rejected title counts
	// against.
	negBaseline = 0.6
	// A title shown restAfterViews times without being opened rests for
	// restFor.
	restAfterViews = 6
	restFor        = 21 * 24 * time.Hour
	// embedTimeout bounds embedding new titles during one computation.
	embedTimeout = 25 * time.Second
)

func watchingNow(now, at time.Time) bool {
	return !at.IsZero() && now.Sub(at) < watchingNowWindow
}

// seedOrder lists titles by weight, with up to recentSeeds recent ones
// (within watchingNowWindow) moved into the first seedSimilarSeeds places:
// the show started yesterday gets its "more like this" even while older
// favourites weigh more. Each promoted title takes the place of the lightest
// one inside, which moves just after.
func seedOrder[T any](titles []T, info func(T) (float64, time.Time), now time.Time) []T {
	ordered := append([]T(nil), titles...)
	sort.SliceStable(ordered, func(i, j int) bool {
		wi, _ := info(ordered[i])
		wj, _ := info(ordered[j])
		return wi > wj
	})
	if len(ordered) <= seedSimilarSeeds {
		return ordered
	}
	recentInside := 0
	for _, title := range ordered[:seedSimilarSeeds] {
		if _, at := info(title); watchingNow(now, at) {
			recentInside++
		}
	}
	var outside []int
	for i := seedSimilarSeeds; i < len(ordered); i++ {
		if _, at := info(ordered[i]); watchingNow(now, at) {
			outside = append(outside, i)
		}
	}
	sort.SliceStable(outside, func(i, j int) bool {
		_, ai := info(ordered[outside[i]])
		_, aj := info(ordered[outside[j]])
		return ai.After(aj)
	})
	promote := min(len(outside), max(0, recentSeeds-recentInside))
	if promote == 0 {
		return ordered
	}
	chosen := map[int]bool{}
	for _, index := range outside[:promote] {
		chosen[index] = true
	}
	keep := seedSimilarSeeds - promote
	result := append(make([]T, 0, len(ordered)), ordered[:keep]...)
	for i := seedSimilarSeeds; i < len(ordered); i++ {
		if chosen[i] {
			result = append(result, ordered[i])
		}
	}
	result = append(result, ordered[keep:seedSimilarSeeds]...)
	for i := seedSimilarSeeds; i < len(ordered); i++ {
		if !chosen[i] {
			result = append(result, ordered[i])
		}
	}
	return result
}

// dailyJitter is a stable per-day pseudo-random value in [0,1) for a title,
// so the list varies from day to day but not between requests.
func dailyJitter(now time.Time, id string) float64 {
	hash := fnv.New32a()
	_, _ = hash.Write([]byte(now.UTC().Format("2006-01-02") + "\x00" + id))
	return float64(hash.Sum32()%1000) / 1000
}

// rotateWindow is how long one rotation of the recommendations lasts;
// rotateDepth is how many of each title's best matches take turns leading.
const (
	rotateWindow = 6 * time.Hour
	rotateDepth  = 3
	// rotateMargin: matches within this score of the best take turns.
	rotateMargin = 1.0
)

// rotationOffset is a stable 0..n-1 offset for key in the current rotation
// window: the same all window long (Home does not reshuffle between loads),
// different in the next.
func rotationOffset(now time.Time, key string, n int) int {
	if n <= 1 {
		return 0
	}
	hash := fnv.New32a()
	_, _ = hash.Write([]byte(key))
	window := uint64(now.Unix()) / uint64(rotateWindow/time.Second)
	return int((window + uint64(hash.Sum32())) % uint64(n))
}

// rotateHead rotates the first depth entries left by offset; the rest keep
// their order.
func rotateHead[T any](list []T, offset, depth int) []T {
	depth = min(depth, len(list))
	if offset <= 0 || offset >= depth {
		return list
	}
	rotated := make([]T, 0, len(list))
	rotated = append(rotated, list[offset:depth]...)
	rotated = append(rotated, list[:offset]...)
	return append(rotated, list[depth:]...)
}

// shortTitle trims a seed title to its main name for reasons: subtitles after
// ":" or " - " and franchise suffixes are dropped ("Demon Slayer -Kimetsu no
// Yaiba- The Movie: Mugen Train" → "Demon Slayer"), keeping at least three
// characters of the original.
func shortTitle(title string) string {
	short := strings.TrimSpace(title)
	for _, separator := range []string{":", " - ", " -", " – "} {
		if index := strings.Index(short, separator); index >= 3 {
			short = strings.TrimSpace(short[:index])
		}
	}
	if len([]rune(short)) > 40 {
		short = string([]rune(short)[:38]) + "…"
	}
	if short == "" {
		return title
	}
	return short
}

// forEachBounded runs fn(0..n-1) with at most providerConcurrency at once.
func forEachBounded(n int, fn func(int)) {
	var wg sync.WaitGroup
	slots := make(chan struct{}, providerConcurrency)
	for i := 0; i < n; i++ {
		wg.Add(1)
		slots <- struct{}{}
		go func(index int) {
			defer wg.Done()
			defer func() { <-slots }()
			fn(index)
		}(i)
	}
	wg.Wait()
}
