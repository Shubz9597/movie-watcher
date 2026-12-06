import { lazy, Suspense, useEffect, useState } from 'react';
import { ProfileButton } from './shared/ProfileGate';
import { ChevronLeft, LibraryBig, Search, Settings } from 'lucide-react';
import { loadSeeAllPage } from '../lib/route-loaders';
import { SEARCH_FOCUS_EVENT } from '../lib/search-session';
import { loadSearchPage } from '../lib/route-loaders';
import torWatchLogo from '../assets/torwatch-app-icon.png';

const DesktopSettingsDialog = lazy(() => import('./shared/DesktopSettingsDialog').then((module) => ({ default: module.DesktopSettingsDialog })));

type Navigate = (path: string, params?: Record<string, string>) => void;

export default function AppHeader({ navigate, routePath = 'home', onBack }: { navigate: Navigate; routePath?: string; onBack?: () => void }) {
  const [settingsOpen, setSettingsOpen] = useState(false);

  // Search is the same page as on the phone (posters, last search kept).
  // Opening it puts the cursor in its box with the last search selected.
  const openSearch = () => {
    if (routePath !== 'search') navigate('search');
    window.setTimeout(() => window.dispatchEvent(new Event(SEARCH_FOCUS_EVENT)), routePath === 'search' ? 0 : 120);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        openSearch();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const browse = (title: string, api: string, kind: string) => {
    navigate('see-all', { title, api, kind });
  };

  return (
    <header className="app-header sticky top-10 z-40 border-b border-white/[0.08] bg-[#0a0a0a]/95 backdrop-blur-xl">
      <div className="mx-auto flex h-16 max-w-[1600px] items-center gap-4 px-5 md:px-8 xl:px-12">
        {onBack && routePath !== 'home' ? (
          <button
            type="button"
            onClick={onBack}
            aria-label="Back"
            title="Back (Alt+Left)"
            className="-mr-2 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white/75 transition hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
          >
            <ChevronLeft className="h-6 w-6" strokeWidth={1.7} aria-hidden="true" />
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => navigate('home')}
          className="brand-home group inline-flex h-12 shrink-0 items-center gap-2 rounded-xl transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
          aria-label="TorWatch home"
        >
          <img
            src={torWatchLogo}
            alt=""
            className="h-9 w-9 object-contain transition-opacity group-hover:opacity-85"
          />
          <span className="brand-wordmark">Tor<span>Watch</span></span>
        </button>

        <nav className="hidden items-center gap-1 border-l border-white/10 pl-4 lg:flex" aria-label="Browse library">
          <button type="button" onClick={() => navigate('home')} aria-current={routePath === 'home' ? 'page' : undefined} className="header-nav-home min-h-11 rounded-full px-3.5 py-2 text-sm text-white/65 transition hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50">Discover</button>
          <button
            type="button"
            onClick={() => browse('Trending movies', 'tmdb:trending:movie', 'movie')}
            onPointerEnter={() => void loadSeeAllPage()}
            onFocus={() => void loadSeeAllPage()}
            className="min-h-11 rounded-full px-3.5 py-2 text-sm text-white/65 transition hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
          >
            Movies
          </button>
          <button
            type="button"
            onClick={() => browse('Trending series', 'tmdb:trending:tv', 'tv')}
            onPointerEnter={() => void loadSeeAllPage()}
            onFocus={() => void loadSeeAllPage()}
            className="min-h-11 rounded-full px-3.5 py-2 text-sm text-white/65 transition hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
          >
            Series
          </button>
          <button
            type="button"
            onClick={() => browse('Trending anime', 'anilist:trending:anime', 'anime')}
            onPointerEnter={() => void loadSeeAllPage()}
            onFocus={() => void loadSeeAllPage()}
            className="min-h-11 rounded-full px-3.5 py-2 text-sm text-white/65 transition hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
          >
            Anime
          </button>
        </nav>

        <div className="ml-auto flex items-center gap-2">
          {/* Shared Library destination (M3.3): the household library lives
              on the server; the page renders its availability truthfully. */}
          <button
            type="button"
            onClick={() => navigate('library', { collection: 'watch-later' })}
            aria-label="Library"
            aria-current={routePath.startsWith('library') ? 'page' : undefined}
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-sm font-semibold text-white/80 transition hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50 md:w-auto md:gap-2.5 md:px-3.5"
          >
            <LibraryBig className="h-5 w-5 shrink-0" strokeWidth={1.9} aria-hidden="true" />
            <span className="hidden md:inline">Library</span>
          </button>
          <button
            type="button"
            aria-label="Search titles"
            aria-current={routePath === 'search' ? 'page' : undefined}
            onClick={openSearch}
            onPointerEnter={() => void loadSearchPage()}
            onFocus={() => void loadSearchPage()}
            className="flex h-11 w-11 items-center justify-center rounded-full border border-white/15 text-white/75 transition hover:border-white/30 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50 md:min-h-11 md:w-72 md:justify-start md:gap-2.5 md:bg-transparent md:px-4 md:py-2 md:text-left md:text-sm md:text-white/65 xl:w-80"
          >
            <Search className="h-4 w-4" strokeWidth={1.7} />
            <span className="hidden md:inline">Search titles</span>
            <kbd className="type-caption ml-auto hidden font-sans text-white/65 md:inline">Ctrl K</kbd>
          </button>
          <ProfileButton className="shrink-0" />
          <button
            type="button"
            aria-label="Settings"
            title="Settings"
            onClick={() => setSettingsOpen(true)}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-white/15 text-white/75 transition hover:border-white/30 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
          >
            <Settings className="h-4 w-4" strokeWidth={1.7} />
          </button>
          {settingsOpen ? (
            <Suspense fallback={null}>
              <DesktopSettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
            </Suspense>
          ) : null}
        </div>
      </div>
    </header>
  );
}
