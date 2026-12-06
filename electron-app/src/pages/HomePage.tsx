import React, { memo, useCallback, useEffect, useState, useMemo, useRef } from 'react';
import CarouselRow from '../components/CarouselRow';
import { ChevronLeft, ChevronRight, Film, Pause, Play, X } from 'lucide-react';
import { LibraryToggle } from '../components/shared/LibraryToggle';
import type { MovieCard } from '../lib/types';
import { getMovies, getTvShows, getTrendingAnime } from '../lib/services/catalog-gateway';
import { getContinueList } from '../lib/services/continue-service';
import { getVodBase } from '../lib/api-client';
import { getDeviceId } from '../lib/device-id';
import { isTmdbAnime, selectAniListCatalog } from '../lib/anime-catalog';
import { loadTitlePage } from '../lib/route-loaders';
import { usePullToRefresh } from '../lib/pull-to-refresh';
import { ContinueCarousel } from '../components/shared/ContinueCarousel';
import { RailArrows } from '../components/shared/RailArrows';
import { RecommendationRow } from '../components/shared/RecommendationRow';
import { ACTION_PRIMARY_CLASS, ACTION_SECONDARY_CLASS } from '../lib/design-tokens';
import { isUnreachable, OFFLINE_MESSAGE } from '../lib/user-error';
import { requestReconnect } from '../lib/connection-banner';
import { TitleWordmark } from '../components/shared/TitleWordmark';
import { bffTitleDetail } from '../lib/services/catalog-bff';

type ContinueItem = {
  seriesId: string;
  season: number;
  episode: number;
  position_s: number;
  duration_s: number;
  percent: number;
  updated_at: string;
  title: string;
  posterPath: string | null;
  backdropPath?: string | null;
  year?: number;
  kind: 'movie' | 'tv' | 'anime';
  tmdbId?: number;
  malId?: number;
  anilistId?: number;
  sourceAvailable: boolean;
  sourceName?: string;
  upNext: boolean;
};

// Module-level cache to prevent duplicate calls across React Strict Mode re-renders
const continueFetchCache = new Map<string, { timestamp: number; data: ContinueItem[] }>();
const CONTINUE_CACHE_TTL = 5000; // 5 seconds cache
// Bumped by pull-to-refresh so the ContinueRail refetches instead of using
// its short-lived cache.
let continueCacheEpoch = 0;
function invalidateContinueCache(): void {
  continueCacheEpoch += 1;
  continueFetchCache.clear();
}
const catalogRequests = {
  movies: null as AbortController | null,
  tv: null as AbortController | null,
  anime: null as AbortController | null,
};

type FeaturedItem = MovieCard & { kind: 'movie' | 'tv' | 'anime' };

/** At most 7 dots, following the current title; the end dots shrink when
 *  more titles lie beyond them (the hero can rotate through ~20). */
const MAX_FEATURED_DOTS = 7;
function featuredDotWindow(count: number, current: number): Array<{ index: number; edge: boolean }> {
  if (count <= MAX_FEATURED_DOTS) return Array.from({ length: count }, (_, index) => ({ index, edge: false }));
  const start = Math.min(Math.max(0, current - Math.floor(MAX_FEATURED_DOTS / 2)), count - MAX_FEATURED_DOTS);
  return Array.from({ length: MAX_FEATURED_DOTS }, (_, offset) => {
    const index = start + offset;
    const edge = (offset === 0 && start > 0) || (offset === MAX_FEATURED_DOTS - 1 && index < count - 1);
    return { index, edge };
  });
}

/** The catalog id of a hero item (same rule as its Watch later toggle). */
function featuredCatalogId(item: FeaturedItem): string {
  return item.catalogId ?? (item.kind === 'anime' && item.sourceProvider !== 'tmdb'
    ? `anilist:${item.id}`
    : `tmdb:${item.sourceKind === 'movie' || item.kind === 'movie' ? 'movie' : 'tv'}:${item.id}`);
}

function buildFeaturedQueue(movies: MovieCard[], series: MovieCard[], anime: MovieCard[]): FeaturedItem[] {
  // M1.4 UI pass: a deeper, dynamic queue (was 6+6+6 capped at 8) so the
  // auto-advancing hero keeps serving fresh highlights for minutes, not one
  // screen's worth of content.
  const candidates: FeaturedItem[] = [
    ...movies.slice(0, 12).map((item) => ({ ...item, kind: 'movie' as const })),
    ...series.slice(0, 12).map((item) => ({ ...item, kind: 'tv' as const })),
    ...anime.slice(0, 12).map((item) => ({ ...item, kind: 'anime' as const })),
  ].filter((item) => Boolean(item.title && item.backdropUrl));

  for (let index = candidates.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [candidates[index], candidates[swapIndex]] = [candidates[swapIndex], candidates[index]];
  }

  return candidates.slice(0, 14);
}

function preloadBackdrop(url?: string | null): Promise<void> {
  if (!url) return Promise.resolve();
  return new Promise((resolve) => {
    const image = new Image();
    let settled = false;
    const timeout = window.setTimeout(finish, 5000);
    function finish() {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      resolve();
    }
    image.onload = finish;
    image.onerror = finish;
    image.src = url;
    if (image.complete) resolve();
  });
}

// Memoized: the hero carousel re-renders HomePage every 8 s (featuredIndex
// rotation); the rail's props are stable, so memo keeps the 12 continue
// cards from reconciling on every tick.
const ContinueRail = memo(function ContinueRail({ navigate, variant = 'rail', onResumeRequest, reloadKey = 0 }: {
  navigate: (path: string, params?: Record<string, string>) => void;
  // 'rail' is the characterized desktop presentation (default); 'carousel'
  // is the accepted compact alpha presentation (ContinueCarousel).
  variant?: 'rail' | 'carousel';
  onResumeRequest?: (item: ContinueItem) => void;
  reloadKey?: number;
}) {
  const subjectId = useMemo(getDeviceId, []);
  const [rows, setRows] = useState<ContinueItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [dismissError, setDismissError] = useState<string | null>(null);
  const [dismissingKey, setDismissingKey] = useState<string | null>(null);
  const fetchingRef = React.useRef(false);

  useEffect(() => {
    if (!subjectId || fetchingRef.current) return;

    // Check cache first (pull-to-refresh bumps the epoch to force a refetch)
    const cached = reloadKey === 0 ? continueFetchCache.get(subjectId) : undefined;
    if (cached && Date.now() - cached.timestamp < CONTINUE_CACHE_TTL) {
      console.log('[ContinueRail] Using cached data');
      setRows(cached.data);
      setLoading(false);
      return;
    }

    const ctrl = new AbortController();
    fetchingRef.current = true;
    setLoading(true);
    console.log('[ContinueRail] Fetching continue list for:', subjectId);
    getContinueList(subjectId, 12)
      .then((xs: ContinueItem[]) => {
        if (ctrl.signal.aborted) return;
        console.log('[ContinueRail] Received', xs.length, 'items');
        // Cache the result
        continueFetchCache.set(subjectId, { timestamp: Date.now(), data: xs });
        setRows(xs);
      })
      .catch((err) => {
        if (ctrl.signal.aborted) return;
        console.error('[ContinueRail] Error:', err);
        setRows([]);
      })
      .finally(() => {
        if (!ctrl.signal.aborted) {
          setLoading(false);
          fetchingRef.current = false;
        }
      });
    return () => {
      ctrl.abort();
      fetchingRef.current = false;
    };
  }, [subjectId, reloadKey]);

  // In-flight guard lives in a ref: the useCallback closure would otherwise
  // read a stale `dismissingKey` (always null) and allow a double POST.
  const dismissingRef = useRef(false);
  const legacyRailRef = useRef<HTMLDivElement>(null);
  const dismiss = useCallback(async (it: ContinueItem) => {
    const itemKey = `${it.seriesId}-${it.season}-${it.episode}`;
    if (dismissingRef.current) return;
    dismissingRef.current = true;
    setDismissingKey(itemKey);
    setDismissError(null);
    try {
      const response = await fetch(`${getVodBase()}/v1/continue/dismiss`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subjectId,
          seriesId: it.seriesId,
          season: it.season,
          episode: it.episode,
        }),
      });
      if (!response.ok) throw new Error(`Dismiss failed (${response.status})`);
      setRows((items) => {
        const nextRows = items.filter((item) => !(
          item.seriesId === it.seriesId && item.season === it.season && item.episode === it.episode
        ));
        continueFetchCache.set(subjectId, { timestamp: Date.now(), data: nextRows });
        return nextRows;
      });
    } catch (error) {
      console.error('[ContinueRail] Could not remove item:', error);
      setDismissError('Couldn’t remove that title. Try again.');
    } finally {
      dismissingRef.current = false;
      setDismissingKey(null);
    }
  }, []);

    const handleDismiss = useCallback((item: ContinueItem) => void dismiss(item), [dismiss]);

// Stabilized for the memoized ContinueCarousel (see openItem note above).
  const openResumeSources = useCallback((it: ContinueItem) => {
    const isAnimeSeries = it.seriesId?.startsWith('mal:') || it.seriesId?.startsWith('anilist:');
    const kind = it.kind || (it.seriesId?.startsWith('tmdb:movie:') ? 'movie' : isAnimeSeries ? 'anime' : 'tv');
    const id = kind === 'anime' ? it.anilistId : it.tmdbId;
    if (!id) {
      console.error('[ContinueRail] Cannot open source list without a provider title id', it.seriesId);
      return;
    }

    const titleParams: Record<string, string> = {
      kind,
      id: String(id),
      resumeSubjectId: subjectId,
      resumeSeriesId: it.seriesId,
      resumeSeason: String(it.season),
      resumeEpisode: String(it.episode),
    };
    if (kind === 'anime' && it.malId) titleParams.malId = String(it.malId);
    navigate('title', titleParams);
  }, [navigate, subjectId]);

  const handleResume = useCallback((item: ContinueItem) => {
    if (onResumeRequest) onResumeRequest(item);
    else openResumeSources(item);
  }, [onResumeRequest, openResumeSources]);

  if (loading) {
    return (
      <section className="continue-section tw-cull py-6 md:py-10">
        <div className="mb-4">
          <h2 className="type-row-title text-white">Continue watching</h2>
        </div>
        <div className="hide-scrollbar flex gap-4 overflow-x-auto pb-2">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="w-[148px] shrink-0 sm:w-[164px] md:w-[178px] xl:w-[190px]">
              <div className="aspect-[2/3] rounded-lg bg-white/[0.06] animate-pulse" />
              <div className="mt-2 flex gap-1.5">
                <div className="h-7 flex-1 animate-pulse rounded-lg bg-white/[0.05]" />
                <div className="h-7 w-8 animate-pulse rounded-lg bg-white/[0.05]" />
              </div>
            </div>
          ))}
        </div>
      </section>
    );
  }

  if (!rows.length) return null;

  return (
    <section className="continue-section tw-cull py-6 md:py-10">
      <div className="mb-4">
        <h2 className="type-row-title text-white">Continue watching</h2>
      </div>
      {dismissError ? (
        <p className="type-body mb-4 rounded-lg border border-red-300/20 bg-red-950/30 px-4 py-3 text-red-100" role="alert">
          {dismissError}
        </p>
      ) : null}
      {variant === 'carousel' ? (
        <ContinueCarousel
          items={rows}
          onResumeRequest={handleResume}
          onOpenTitle={openResumeSources}
          onDismiss={handleDismiss}
        />
      ) : (
      <div className="relative" style={{ '--rail-caption': '0.5rem' } as React.CSSProperties}>
      <div ref={legacyRailRef} className="hide-scrollbar flex snap-x snap-mandatory gap-3.5 overflow-x-auto pb-2 md:gap-4">
        {rows.map((it) => {
          const isAnimeSeries = it.seriesId?.startsWith('mal:') || it.seriesId?.startsWith('anilist:');
          const kind = it.kind || (it.seriesId?.startsWith('tmdb:movie:') ? 'movie' : isAnimeSeries ? 'anime' : 'tv');
          const pct = Math.max(0, Math.min(100, Math.round(Number(it.percent) || 0)));
          const displayTitle = it.title || it.seriesId;
          return (
            <div
              key={`${it.seriesId}-${it.season}-${it.episode}`}
              className="group relative w-[148px] shrink-0 snap-start sm:w-[164px] md:w-[178px] xl:w-[190px]"
            >
              <button
                type="button"
                onClick={() => openResumeSources(it)}
                onPointerEnter={() => void loadTitlePage()}
                onFocus={() => void loadTitlePage()}
                className="relative aspect-[2/3] w-full overflow-hidden rounded-lg border border-white/[0.08] bg-[#151515] transition duration-300 group-hover:-translate-y-1 group-hover:border-white/30"
              >
                {it.posterPath ? (
                  <img
                    src={it.posterPath}
                    alt={displayTitle}
                    width="342"
                    height="513"
                    loading="lazy"
                    decoding="async"
                    className="absolute inset-0 h-full w-full object-cover transition-transform duration-700 ease-out group-hover:scale-105"
                  />
                ) : (
                  <div className="absolute inset-0 flex items-center justify-center bg-gradient-to-br from-white/[0.08] to-white/[0.025] text-white/30">
                    <Film className="h-8 w-8" aria-hidden="true" />
                  </div>
                )}

                <div className="absolute inset-0 bg-gradient-to-t from-black via-black/40 to-transparent opacity-90" />

                <div className="absolute inset-x-0 bottom-0 h-1 bg-white/10">
                  <div className="h-full bg-white transition-all" style={{ width: `${pct}%` }} />
                </div>

                <div className="absolute left-2 top-2">
                  <span className="type-caption text-numeric rounded-md bg-black/70 px-2 py-1 text-white/90 backdrop-blur-sm">
                    {kind !== 'movie'
                      ? `S${String(it.season).padStart(2, '0')}E${String(it.episode).padStart(2, '0')}`
                      : `${pct}%`}
                  </span>
                </div>

                <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                  <div className="flex h-11 w-11 items-center justify-center rounded-full bg-white text-black">
                    <Play className="h-4 w-4 ml-0.5 fill-current" />
                  </div>
                </div>

                <div className="absolute inset-x-2 bottom-3 space-y-0.5">
                  <div className="line-clamp-2 text-sm font-medium leading-5 text-white">{displayTitle}</div>
                  {it.upNext ? (
                    <div className="type-caption text-white/70">Up next{kind !== 'movie' ? ` · S${it.season} E${it.episode}` : ''}</div>
                  ) : it.year ? (
                    <div className="type-caption text-numeric text-white/70">{it.year}</div>
                  ) : null}
                </div>
              </button>

              <button
                type="button"
                className="absolute right-0 top-0 z-20 flex h-12 w-12 items-center justify-center text-white/80 transition hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 disabled:cursor-wait disabled:opacity-50"
                onClick={() => void dismiss(it)}
                disabled={Boolean(dismissingKey)}
                aria-label={`Remove ${displayTitle} from Continue watching`}
              >
                <X className="h-5 w-5 [filter:drop-shadow(0_1px_2px_rgb(0_0_0/90%))]" aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>
      <RailArrows railRef={legacyRailRef} label="Continue watching" contentKey={rows.length} />
      </div>
      )}
    </section>
  );
});

export default function HomePage({ navigate, continueVariant = 'carousel', onResumeRequest, recommendationDeps }: {
  navigate: (path: string, params?: Record<string, string>) => void;
  continueVariant?: 'rail' | 'carousel';
  onResumeRequest?: (item: ContinueItem) => void;
  recommendationDeps?: { fetchImpl?: typeof fetch };
}) {
  const [movies, setMovies] = useState<MovieCard[]>([]);
  const [moviesLoading, setMoviesLoading] = useState(true);
  const [moviesError, setMoviesError] = useState<string | null>(null);

  const [series, setSeries] = useState<MovieCard[]>([]);
  const [seriesLoading, setSeriesLoading] = useState(true);
  const [seriesError, setSeriesError] = useState<string | null>(null);

  const [anime, setAnime] = useState<MovieCard[]>([]);
  const [animeLoading, setAnimeLoading] = useState(true);
  const [animeError, setAnimeError] = useState<string | null>(null);
  const [catalogReloadToken, setCatalogReloadToken] = useState(0);
  const [featuredItems, setFeaturedItems] = useState<FeaturedItem[]>([]);
  const [featuredIndex, setFeaturedIndex] = useState(0);
  const [featuredUserPaused, setFeaturedUserPaused] = useState(false);
  const [featuredPointerPaused, setFeaturedPointerPaused] = useState(false);
  const [featuredFocusPaused, setFeaturedFocusPaused] = useState(false);
  const [failedBackdrop, setFailedBackdrop] = useState<string | null>(null);
  const featuredMoveId = useRef(0);
  const featuredPaused = featuredUserPaused || featuredPointerPaused || featuredFocusPaused;

  useEffect(() => {
    const ac = new AbortController();

    async function loadMovies() {
      // Skip if already fetching
      if (catalogRequests.movies) {
        console.log('[HomePage] Movies request already in flight, skipping');
        return;
      }
      const requestAc = new AbortController();
      catalogRequests.movies = requestAc;
      try {
        setMoviesLoading(true);
        setMoviesError(null);
        console.log('[HomePage] Fetching movies');
        const data = await getMovies(1, 'trending');
        if (ac.signal.aborted || requestAc.signal.aborted) return;
        const cards = data.items;
        console.log('[HomePage] Received', cards.length, 'movies');
        setMovies(cards.filter((card: MovieCard) => !isTmdbAnime(card)));
      } catch (err) {
        if (ac.signal.aborted || requestAc.signal.aborted) return;
        console.error('[HomePage] Error loading movies:', err);
        setMovies([]);
        setMoviesError(isUnreachable(err) ? OFFLINE_MESSAGE : 'Couldn’t load movies.');
      } finally {
        if (!ac.signal.aborted && !requestAc.signal.aborted) {
          setMoviesLoading(false);
        }
        catalogRequests.movies = null;
      }
    }

    async function loadTv() {
      // Skip if already fetching
      if (catalogRequests.tv) {
        console.log('[HomePage] TV request already in flight, skipping');
        return;
      }
      const requestAc = new AbortController();
      catalogRequests.tv = requestAc;
      try {
        setSeriesLoading(true);
        setSeriesError(null);
        console.log('[HomePage] Fetching TV shows');
        const data = await getTvShows(1, 'trending');
        if (ac.signal.aborted || requestAc.signal.aborted) return;
        const cards = data.items;
        console.log('[HomePage] Received', cards.length, 'TV shows');
        setSeries(cards.filter((card: MovieCard) => !isTmdbAnime(card)));
      } catch (err) {
        if (ac.signal.aborted || requestAc.signal.aborted) return;
        console.error('[HomePage] Error loading TV:', err);
        setSeries([]);
        setSeriesError('Couldn’t load series.');
      } finally {
        if (!ac.signal.aborted && !requestAc.signal.aborted) {
          setSeriesLoading(false);
        }
        catalogRequests.tv = null;
      }
    }

    async function loadAnime() {
      // Skip if already fetching
      if (catalogRequests.anime) {
        console.log('[HomePage] Anime request already in flight, skipping');
        return;
      }
      const requestAc = new AbortController();
      catalogRequests.anime = requestAc;
      try {
        setAnimeLoading(true);
        setAnimeError(null);
        console.log('[HomePage] Fetching anime from AniList');
        const data = await getTrendingAnime(1);
        if (ac.signal.aborted || requestAc.signal.aborted) return;
        const cards = selectAniListCatalog(data.items);
        console.log('[HomePage] Received', cards.length, 'AniList anime');
        setAnime(cards);
      } catch (err) {
        if (ac.signal.aborted || requestAc.signal.aborted) return;
        console.error('[HomePage] Error loading anime:', err);
        setAnime([]);
        setAnimeError('Couldn’t load anime.');
      } finally {
        if (!ac.signal.aborted && !requestAc.signal.aborted) {
          setAnimeLoading(false);
        }
        catalogRequests.anime = null;
      }
    }

    loadMovies();
    loadTv();
    loadAnime();

    return () => {
      ac.abort();
      // Abort any active requests
      if (catalogRequests.movies) {
        catalogRequests.movies.abort();
        catalogRequests.movies = null;
      }
      if (catalogRequests.tv) {
        catalogRequests.tv.abort();
        catalogRequests.tv = null;
      }
      if (catalogRequests.anime) {
        catalogRequests.anime.abort();
        catalogRequests.anime = null;
      }
    };
  }, [catalogReloadToken]);

  useEffect(() => {
    if (moviesLoading || seriesLoading || animeLoading) return;
    const queue = buildFeaturedQueue(movies, series, anime);
    let cancelled = false;

    void preloadBackdrop(queue[0]?.backdropUrl).then(() => {
      if (cancelled) return;
      featuredMoveId.current += 1;
      setFeaturedIndex(0);
      setFeaturedItems(queue);
      for (const item of queue.slice(1)) {
        void preloadBackdrop(item.backdropUrl);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [movies, series, anime, moviesLoading, seriesLoading, animeLoading]);

  const featuredItem = featuredItems[featuredIndex % Math.max(featuredItems.length, 1)];
  // Hero titles show their logo artwork (title detail artwork.logo); this
  // and the next item are looked up so a rotation never waits on it.
  const [heroLogos, setHeroLogos] = useState<Record<string, string | null>>({});
  useEffect(() => {
    if (!featuredItems.length) return;
    const wanted = [featuredItem, featuredItems[(featuredIndex + 1) % featuredItems.length]]
      .filter((item): item is FeaturedItem => Boolean(item))
      .map(featuredCatalogId)
      .filter((id) => !(id in heroLogos));
    for (const id of wanted) {
      setHeroLogos((logos) => (id in logos ? logos : { ...logos, [id]: null }));
      void bffTitleDetail(id)
        .then((row) => setHeroLogos((logos) => ({ ...logos, [id]: row.artwork?.logo ?? null })))
        .catch(() => {});
    }
  }, [featuredItem, featuredItems, featuredIndex, heroLogos]);
  const featuredLoading = !featuredItems.length && (moviesLoading || seriesLoading || animeLoading);

  useEffect(() => {
    if (featuredIndex >= featuredItems.length && featuredItems.length) setFeaturedIndex(0);
  }, [featuredIndex, featuredItems.length]);

  useEffect(() => {
    if (featuredPaused || featuredItems.length < 2) return;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (reducedMotion.matches) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (document.hidden) return;
      const moveId = featuredMoveId.current + 1;
      featuredMoveId.current = moveId;
      const nextIndex = (featuredIndex + 1) % featuredItems.length;
      void preloadBackdrop(featuredItems[nextIndex]?.backdropUrl).then(() => {
        if (!cancelled && featuredMoveId.current === moveId) setFeaturedIndex(nextIndex);
      });
    }, 8000);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [featuredIndex, featuredItems, featuredPaused]);

  // A dot jumps straight to its title (same preload as the arrows).
  const goToFeatured = async (index: number) => {
    if (!featuredItems.length || index === featuredIndex) return;
    const moveId = featuredMoveId.current + 1;
    featuredMoveId.current = moveId;
    await preloadBackdrop(featuredItems[index]?.backdropUrl);
    if (featuredMoveId.current === moveId) setFeaturedIndex(index);
  };
  // Touch: a horizontal swipe on the hero changes title.
  const swipeStart = useRef<{ x: number; y: number } | null>(null);

  const moveFeatured = async (direction: -1 | 1) => {
    if (!featuredItems.length) return;
    const moveId = featuredMoveId.current + 1;
    featuredMoveId.current = moveId;
    const nextIndex = (featuredIndex + direction + featuredItems.length) % featuredItems.length;
    await preloadBackdrop(featuredItems[nextIndex]?.backdropUrl);
    if (featuredMoveId.current === moveId) setFeaturedIndex(nextIndex);
  };

  // Stabilized: memoized rails (CarouselRow/ContinueCarousel/RecommendationRow)
  // compare props — fresh closures here would defeat the memoization and
  // re-render every card on the hero rotation timer.
  const openItem = useCallback((k: 'movie' | 'tv' | 'anime', item: MovieCard) => {
    const params: Record<string, string> = { kind: k, id: String(item.id) };
    if (k === 'anime' && item.malId) params.malId = String(item.malId);
    if (k === 'anime' && item.sourceProvider === 'tmdb') {
      params.provider = 'tmdb';
      params.mediaKind = item.sourceKind === 'movie' ? 'movie' : 'tv';
    }
    navigate('title', params);
  }, [navigate]);

  // Stable per-kind callbacks (perf): CarouselRow is React.memo'd, but the
  // fresh inline closures `(item) => openItem('movie', item)` previously
  // defeated the memo on every hero-rotation re-render — all three rails
  // (45 cards + toggles) re-rendered every 8 seconds.
  const openMovie = useCallback((item: MovieCard) => openItem('movie', item), [openItem]);
  const openTv = useCallback((item: MovieCard) => openItem('tv', item), [openItem]);
  const openAnime = useCallback((item: MovieCard) => openItem('anime', item), [openItem]);
  const prefetch = useCallback(() => void loadTitlePage(), []);

  // Desktop opens the setup window; mobile/browser shells listen for the
  // shared settings event (the Electron API is absent there).
  const openSetup = useCallback(() => {
    if (window.electronAPI) void window.electronAPI.openSetup();
    else window.dispatchEvent(new CustomEvent('torwatch:open-settings'));
  }, []);
  const catalogUnavailable = !moviesLoading && !seriesLoading && !animeLoading
    && Boolean(moviesError) && Boolean(seriesError) && (Boolean(animeError) || anime.length === 0);
  const retryCatalog = useCallback(() => {
    requestReconnect();
    setCatalogReloadToken((token) => token + 1);
  }, []);

  // Application-wide pull-to-refresh (device pass): refetches the trending
  // catalog shelves AND the continue rail (cache invalidated).
  const [continueReloadKey, setContinueReloadKey] = useState(0);
  const { indicator: pullIndicator } = usePullToRefresh(() => {
    invalidateContinueCache();
    setContinueReloadKey((key) => key + 1);
    setCatalogReloadToken((token) => token + 1);
  });

  return (
    <div className="home-page">
      {pullIndicator}
      {/* No featured title (catalog failure): omit the hero rather than
          show an empty placeholder. */}
      {featuredLoading || featuredItem ? (
      <section
        className="featured-hero relative isolate overflow-hidden"
        onMouseEnter={() => setFeaturedPointerPaused(true)}
        onMouseLeave={() => setFeaturedPointerPaused(false)}
        onFocusCapture={() => setFeaturedFocusPaused(true)}
        onBlurCapture={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setFeaturedFocusPaused(false);
          }
        }}
        aria-label="Trending highlights"
        onTouchStart={(event) => {
          const touch = event.touches[0];
          swipeStart.current = touch ? { x: touch.clientX, y: touch.clientY } : null;
        }}
        onTouchEnd={(event) => {
          const start = swipeStart.current;
          const touch = event.changedTouches[0];
          swipeStart.current = null;
          if (!start || !touch || featuredItems.length < 2) return;
          const dx = touch.clientX - start.x;
          if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(touch.clientY - start.y) * 1.5) void moveFeatured(dx < 0 ? 1 : -1);
        }}
      >
        {featuredItem?.backdropUrl && featuredItem.backdropUrl !== failedBackdrop ? (
          <img
            key={`${featuredItem.kind}-${featuredItem.id}`}
            src={featuredItem.backdropUrl}
            alt=""
            fetchPriority="high"
            decoding="async"
            onError={() => setFailedBackdrop(featuredItem.backdropUrl ?? null)}
            className="featured-art absolute inset-0 -z-20 h-full w-full object-cover object-center"
          />
        ) : (
          <div className="absolute inset-0 -z-20 bg-[#151515]" />
        )}
        <div className="featured-scrim absolute inset-0 -z-10" />

        <div className="featured-content mx-auto flex max-w-[1600px] items-end px-5 md:px-8 xl:px-12">
          <div className="featured-copy max-w-2xl">
            {featuredLoading ? (
              <div aria-label="Loading featured title">
                <div className="h-16 w-3/4 animate-pulse rounded bg-white/10 md:h-20" />
                <div className="mt-6 h-4 w-full max-w-xl animate-pulse rounded bg-white/[0.07]" />
                <div className="mt-2 h-4 w-2/3 animate-pulse rounded bg-white/[0.07]" />
              </div>
            ) : (
              <>
                {/* M1.4 UI pass: the title itself navigates to the detail page
                    (the old "View title" button is gone — the hero's primary
                    action is now saving to Watch Later). */}
                <button
                  type="button"
                  onClick={() => openItem(featuredItem.kind, featuredItem)}
                  className="text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
                >
                  <TitleWordmark
                    logoUrl={featuredItem ? heroLogos[featuredCatalogId(featuredItem)] : null}
                    title={featuredItem?.title || 'TorWatch'}
                    className="featured-wordmark"
                  >
                    <h1 className="type-feature-title text-white transition hover:text-white/85">
                      {featuredItem?.title || 'TorWatch'}
                    </h1>
                  </TitleWordmark>
                </button>
                <div className="featured-meta type-secondary text-numeric mt-5 flex items-center gap-1.5 text-white/70">
                  <span>{featuredItem.kind === 'tv' ? 'Series' : featuredItem.kind === 'anime' ? 'Anime' : 'Movie'}</span>
                  <span aria-hidden="true">·</span>
                  {featuredItem?.year ? <span>{featuredItem.year}</span> : null}
                  {featuredItem?.year && typeof featuredItem?.tmdbRatingPct === 'number' ? <span>·</span> : null}
                  {typeof featuredItem?.tmdbRatingPct === 'number' ? (
                    <span>{featuredItem.tmdbRatingPct}% viewer score</span>
                  ) : null}
                </div>
                {featuredItem?.overview ? (
                  <p className="featured-description measure-compact mt-5 line-clamp-3 text-base leading-7 text-white/70 md:text-lg">
                    {featuredItem.overview}
                  </p>
                ) : null}
              </>
            )}

            <div className="featured-actions mt-8 flex flex-wrap items-center gap-3">
              {/* Every highlight has the same two actions and opaque colors. */}
              {featuredItem ? (
                <button
                  type="button"
                  onClick={() => openItem(featuredItem.kind, featuredItem)}
                  className={ACTION_PRIMARY_CLASS}
                >
                  <Play className="h-4 w-4 fill-current" aria-hidden="true" />
                  Play
                </button>
              ) : null}
              {featuredItem ? (
                (() => {
                  const heroKind = featuredItem.kind;
                  const canonicalId = featuredItem.catalogId ?? (heroKind === 'anime' && featuredItem.sourceProvider !== 'tmdb'
                    ? `anilist:${featuredItem.id}`
                    : `tmdb:${featuredItem.sourceKind === 'movie' || heroKind === 'movie' ? 'movie' : 'tv'}:${featuredItem.id}`);
                  return (
                    <LibraryToggle key={canonicalId} canonicalId={canonicalId} field="watch-later" variant="label" />
                  );
                })()
              ) : null}
            </div>
          </div>
        </div>

        {featuredItems.length > 1 ? (
          <>
            <div className="featured-controls absolute flex items-center">
              {/* Where the rotation is: each dot is a button (44px tall touch
                  area); the current one is the longer gold one. */}
              <div className="featured-dots flex items-center" role="group" aria-label={`Featured ${featuredIndex + 1} of ${featuredItems.length}`}>
                {featuredDotWindow(featuredItems.length, featuredIndex).map(({ index, edge }) => {
                  const item = featuredItems[index];
                  return (
                  <button
                    key={index}
                    type="button"
                    onClick={() => void goToFeatured(index)}
                    aria-label={`Show ${item.title || `featured title ${index + 1}`}`}
                    aria-current={index === featuredIndex ? 'true' : undefined}
                    className="featured-dot grid h-11 min-w-7 place-items-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
                  >
                    <span aria-hidden="true" className={`block rounded-full transition-all ${index === featuredIndex ? 'h-1.5 w-5 bg-[#e7bd82]' : edge ? 'h-1 w-1 bg-white/35' : 'h-1.5 w-1.5 bg-white/45'}`} />
                  </button>
                  );
                })}
              </div>
              <button
                type="button"
                onClick={() => setFeaturedUserPaused((paused) => !paused)}
                className="featured-pause flex h-11 w-11 items-center justify-center rounded-full text-white/80 transition hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
                aria-label={featuredUserPaused ? 'Resume featured title rotation' : 'Pause featured title rotation'}
                aria-pressed={featuredUserPaused}
              >
                {featuredUserPaused ? <Play className="h-4 w-4 fill-current" /> : <Pause className="h-4 w-4 fill-current" />}
              </button>
              <button
                type="button"
                onClick={() => void moveFeatured(-1)}
                className="flex h-12 w-12 items-center justify-center rounded-lg text-white/80 transition hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
                aria-label="Previous featured title"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => void moveFeatured(1)}
                className="flex h-12 w-12 items-center justify-center rounded-lg text-white/80 transition hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
                aria-label="Next featured title"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>

          </>
        ) : null}
      </section>
      ) : null}

      <div className="home-shelves mx-auto max-w-[1600px] px-5 md:px-8 xl:px-12">
        <ContinueRail navigate={navigate} variant={continueVariant} onResumeRequest={onResumeRequest} reloadKey={continueReloadKey} />

        {/* Recommendations follow personal progress, before the broader
            rotating catalog shelves. Items remain mixed across title types. */}
        <RecommendationRow navigate={navigate} deps={recommendationDeps} />

        {/* Spec C5: when every catalog shelf fails, show ONE recovery block
            instead of repeating the same error per rail. */}
        {catalogUnavailable ? (
          <section className="flex min-h-[50vh] flex-col items-center justify-center py-10 text-center" role="alert">
            <h2 className="type-panel-title text-white">Catalog unavailable</h2>
            <p className="type-secondary mt-2 max-w-sm text-white/65">{moviesError === OFFLINE_MESSAGE ? OFFLINE_MESSAGE : 'Your server couldn’t load the catalog. Try again in a moment.'}</p>
            <div className="mt-5 flex flex-wrap justify-center gap-3">
              <button type="button" onClick={retryCatalog} className={ACTION_PRIMARY_CLASS}>
                Retry
              </button>
              <button type="button" onClick={openSetup} className={ACTION_SECONDARY_CLASS}>
                Go to settings
              </button>
            </div>
          </section>
        ) : <div>
          <CarouselRow
          title="Trending movies"
          items={movies}
          loading={moviesLoading}
          error={moviesError}
          onRetry={retryCatalog}
          onOpenSettings={openSetup}
          onOpen={openMovie}
          onPrefetch={prefetch}
          seeAllHref={`/see-all?title=${encodeURIComponent('Trending movies')}&api=${encodeURIComponent('tmdb:trending:movie')}&kind=movie`}
          navigate={navigate}
          libraryKind="movie"
        />

          <CarouselRow
          title="Trending series"
          items={series}
          loading={seriesLoading}
          error={seriesError}
          onRetry={retryCatalog}
          onOpenSettings={openSetup}
          onOpen={openTv}
          onPrefetch={prefetch}
          seeAllHref={`/see-all?title=${encodeURIComponent('Trending series')}&api=${encodeURIComponent('tmdb:trending:tv')}&kind=tv`}
          navigate={navigate}
          libraryKind="tv"
        />

          <CarouselRow
          title="Trending anime"
          items={anime}
          loading={animeLoading && !anime.length}
          error={animeError}
          onRetry={retryCatalog}
          emptyMessage="Anime is unavailable right now."
          onOpen={openAnime}
          onPrefetch={prefetch}
          seeAllHref={`/see-all?title=${encodeURIComponent('Trending anime')}&api=${encodeURIComponent('anilist:trending:anime')}&kind=anime`}
          navigate={navigate}
          libraryKind="anime"
        />
        </div>}
      </div>
    </div>
  );
}





