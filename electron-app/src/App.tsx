import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { RouterProvider } from './lib/router-adapter';
import AppHeader from './components/AppHeader';
import { ConnectionBanner } from './components/shared/ConnectionBanner';
import { UpdateBanner } from './components/shared/UpdateBanner';
import { ProfileGate } from './components/shared/ProfileGate';
import RuntimeStatusBar from './components/RuntimeStatusBar';
import TmdbConnectionGate from './components/TmdbConnectionGate';
import WindowChrome from './components/WindowChrome';
import HomePage from './pages/HomePage';
import { LibraryCategoryPage, LibraryPage } from './pages/LibraryPage';
import { PlatformProvider } from './platform/PlatformProvider';
import { createElectronPlatform } from './platform/electron';
import { LibraryContextProvider } from './lib/library-react';
import { LibraryStore } from './lib/library-store';
import { attachLibrarySync } from './lib/library-sync';
import {
  loadPlayerPage,
  loadSeeAllPage,
  loadTitlePage,
  loadWatchPage,
  loadRecommendationsPage,
  loadSearchPage,
  loadPersonPage,
} from './lib/route-loaders';
import type { CatalogState } from './types/electron';

// The Electron platform is composed once here (M2.3): shared components
// consume ports via usePlatform() instead of window.electronAPI. The
// adapter wraps the same bridge calls, so behavior is unchanged.
const electronPlatform = createElectronPlatform();

// The server-backed household library (M3.3) is composed once for the
// desktop entry. Availability is gated on the server's advertised
// library.household.v1 capability; an origin switch clears the store's
// origin-scoped state through its own subscription. M3.4: the shared sync
// controller adds bounded 15s polling while visible plus refocus/reconnect/
// visibility-resume refreshes.
const libraryStore = new LibraryStore();
attachLibrarySync(libraryStore);

const TitlePage = lazy(loadTitlePage);
const SeeAllPage = lazy(loadSeeAllPage);
const WatchPage = lazy(loadWatchPage);
const PlayerPage = lazy(loadPlayerPage);
const RecommendationsAllPage = lazy(loadRecommendationsPage);
const SearchPage = lazy(loadSearchPage);
const PersonPage = lazy(loadPersonPage);

// Simple hash-based router
function useHashRouter() {
  const [route, setRoute] = useState(() => {
    const hash = window.location.hash.slice(1) || 'home';
    const [path, query] = hash.split('?');
    return { path, params: new URLSearchParams(query || '') };
  });

  useEffect(() => {
    const handleHashChange = () => {
      const hash = window.location.hash.slice(1) || 'home';
      const [path, query] = hash.split('?');
      setRoute({ path, params: new URLSearchParams(query || '') });
    };

    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  const navigate = useCallback((path: string, params: Record<string, string> = {}, options?: { replace?: boolean }) => {
    const query = new URLSearchParams(params).toString();
    const hash = query ? `${path}?${query}` : path;
    if (options?.replace) window.location.replace(`#${hash}`);
    else window.location.hash = hash;
  }, []);

  // Back to the previous page; the first page of a session goes Home.
  const goBack = useCallback(() => {
    if (window.history.length > 1) window.history.back();
    else navigate('home', {}, { replace: true });
  }, [navigate]);

  // Alt+Left and the mouse's back button, as in a browser (the player page
  // has its own keys and Back).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey && event.key === 'ArrowLeft' && !window.location.hash.startsWith('#player')) {
        event.preventDefault();
        goBack();
      }
    };
    const onMouse = (event: MouseEvent) => {
      if (event.button === 3 && !window.location.hash.startsWith('#player')) {
        event.preventDefault();
        goBack();
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mouseup', onMouse);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mouseup', onMouse);
    };
  }, [goBack]);

  return { route, navigate, goBack };
}

export default function App() {
  const { route, navigate, goBack } = useHashRouter();
  const [catalogState, setCatalogState] = useState<CatalogState>({
    status: 'checking',
    issue: '',
    hasSavedCredential: false,
  });

  useEffect(() => {
    void libraryStore.refreshCapability();
  }, []);

  useEffect(() => {
    let active = true;
    const api = window.electronAPI;
    if (!api?.getCatalogState) {
      setCatalogState({
        status: 'needs-setup',
        issue: 'Secure settings could not be loaded. Restart TorWatch and try again.',
        hasSavedCredential: false,
      });
      return () => { active = false; };
    }
    api.getCatalogState().then((state) => {
      if (active) setCatalogState(state);
    }).catch((error) => {
      console.error('[Catalog] Could not read catalog state:', error);
      if (active) {
        setCatalogState({
          status: 'needs-setup',
          issue: 'Secure settings could not be loaded. Restart TorWatch and try again.',
          hasSavedCredential: false,
        });
      }
    });
    const unsubscribe = api.onCatalogState?.((state) => setCatalogState(state));
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, []);

  if (catalogState.status !== 'ready') {
    return (
      <div className="app-surface min-h-screen bg-[#0a0a0a] text-white">
        <WindowChrome />
        {catalogState.status === 'checking' ? <CatalogChecking /> : <TmdbConnectionGate state={catalogState} />}
      </div>
    );
  }

  const isPlayerPage = route.path === 'player';
  const isKnownRoute = ['home', 'title', 'see-all', 'watch', 'player', 'library', 'library-category', 'recommendations', 'search', 'person'].includes(route.path);

  return (
    <PlatformProvider platform={electronPlatform}>
      <LibraryContextProvider store={libraryStore}>
      <RouterProvider navigate={navigate}>
      <div className="app-surface min-h-screen bg-[#0a0a0a] text-white">
        <WindowChrome />
        {!isPlayerPage ? (
          <>
            <AppHeader navigate={navigate} routePath={route.path} onBack={goBack} />
            {/* As on the phone: Reconnecting… / Server offline / Connected. */}
            <ConnectionBanner stickTo="top-[6.5rem]" />
            <UpdateBanner stickTo="top-[6.5rem]" />
            <RuntimeStatusBar />
            <ProfileGate />
          </>
        ) : null}
        <main className={isPlayerPage || route.path === 'search' ? '' : 'pb-16'}>
          <Suspense fallback={<RouteFallback />}>
            {route.path === 'home' && <HomePage navigate={navigate} />}
            {route.path === 'library' && (
              <LibraryPage
                navigate={navigate}
                library={libraryStore}
                provider={null}
                collection={route.params.get('collection') === 'favourites' ? 'favourites' : 'watch-later'}
                sort={route.params.get('sort') === 'title' ? 'title' : 'recent'}
              />
            )}
            {route.path === 'library-category' && (
              <LibraryCategoryPage
                navigate={navigate}
                library={libraryStore}
                provider={null}
                collection={route.params.get('collection') === 'favourites' ? 'favourites' : 'watch-later'}
                kind={(route.params.get('kind') === 'series' || route.params.get('kind') === 'anime'
                  ? route.params.get('kind')
                  : 'movie') as 'movie' | 'series' | 'anime'}
                sort={route.params.get('sort') === 'title' ? 'title' : 'recent'}
              />
            )}
            {route.path === 'title' && (
              <TitlePage
                navigate={navigate}
                kind={route.params.get('kind') || 'movie'}
                id={route.params.get('id') || ''}
                params={Object.fromEntries(route.params)}
              />
            )}
            {route.path === 'person' && (
              <PersonPage navigate={navigate} id={route.params.get('id') || ''} name={route.params.get('name') || ''} />
            )}
            {route.path === 'see-all' && (
              <SeeAllPage
                navigate={navigate}
                title={route.params.get('title') || 'Browse'}
                api={route.params.get('api') || ''}
                kind={route.params.get('kind') || 'movie'}
              />
            )}
            {route.path === 'recommendations' && (
              <RecommendationsAllPage navigate={navigate} />
            )}
            {route.path === 'search' && (
              // The phone's search page, in a frame below the header so its
              // results scroll (and are kept on Back) on their own.
              <div className="desktop-search-frame">
                <SearchPage navigate={navigate} />
              </div>
            )}
            {route.path === 'watch' && (
              <WatchPage
                navigate={navigate}
                params={Object.fromEntries(route.params)}
              />
            )}
            {route.path === 'player' && (
              <PlayerPage
                navigate={navigate}
                params={Object.fromEntries(route.params)}
              />
            )}
          </Suspense>
          {!isKnownRoute && (
            <section className="mx-auto flex min-h-[70vh] max-w-xl flex-col items-center justify-center px-6 text-center">
              <p className="text-sm text-white/60">This page is not available.</p>
              <h1 className="type-section-title mt-3 text-white">Return to your library</h1>
              <p className="measure-compact type-body mt-4 text-white/70">
                The link may be outdated or incomplete. Your library and viewing progress are still available.
              </p>
              <button
                type="button"
                onClick={() => navigate('home')}
                className="mt-7 min-h-12 rounded-lg bg-white px-5 py-2.5 text-sm text-black transition hover:bg-white/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-black"
              >
                Back to TorWatch
              </button>
            </section>
          )}
        </main>
      </div>
      </RouterProvider>
      </LibraryContextProvider>
    </PlatformProvider>
  );
}

function CatalogChecking() {
  return (
    <main className="flex min-h-[calc(100vh-40px)] items-center justify-center px-6" role="status">
      <div className="flex items-center gap-3 text-sm text-white/55">
        <span className="h-2 w-2 animate-pulse rounded-full bg-white/70" />
        Checking TMDb…
      </div>
    </main>
  );
}

function RouteFallback() {
  return (
    <div className="mx-auto flex min-h-[70vh] max-w-[1600px] items-center px-5 md:px-8 xl:px-12" role="status">
      <div className="w-full max-w-xl animate-pulse" aria-label="Loading view">
        <div className="h-3 w-24 rounded bg-white/10" />
        <div className="mt-6 h-12 w-3/4 rounded bg-white/10" />
        <div className="mt-6 h-4 w-full rounded bg-white/[0.06]" />
        <div className="mt-3 h-4 w-2/3 rounded bg-white/[0.06]" />
      </div>
    </div>
  );
}



