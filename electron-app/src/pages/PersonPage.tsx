// PersonPage: one actor's or film-maker's films and shows, best known first.
// Opened from a title's cast and credits, and from the people in Search.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { PageBackButton } from '../components/shared/PageBackButton';
import { PersonPhoto } from '../components/shared/PeopleRow';
import PosterCard from '../components/PosterCard';
import { ACTION_PRIMARY_CLASS } from '../lib/design-tokens';
import { titleRouteParams } from '../lib/canonical-route';
import { loadTitlePage } from '../lib/route-loaders';
import { personRole } from '../lib/search-label';
import { backendTitleToCard, bffPerson, CatalogBffError, type Person } from '../lib/services/catalog-bff';
import type { MovieCard } from '../lib/types';

type State = { status: 'loading' | 'ready' | 'missing' | 'failed'; person: Person | null };

const KIND_LABEL = { movie: 'Movie', series: 'Series', anime: 'Anime' } as const;

export default function PersonPage({ navigate, id, name }: {
  navigate: (path: string, params?: Record<string, string>) => void;
  id: string;
  /** Shown while the page loads. */
  name: string;
}) {
  const [state, setState] = useState<State>({ status: 'loading', person: null });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading', person: null });
    bffPerson(id).then(
      (person) => { if (!cancelled) setState({ status: 'ready', person }); },
      (error) => {
        if (cancelled) return;
        const missing = error instanceof CatalogBffError && error.code === 'person_not_found';
        setState({ status: missing ? 'missing' : 'failed', person: null });
      },
    );
    return () => { cancelled = true; };
  }, [id, attempt]);

  const { person } = state;
  const prefetchTitle = useCallback(() => void loadTitlePage(), []);
  const cards = useMemo(() => (person?.titles ?? []).map((title) => ({
    key: title.id,
    label: KIND_LABEL[title.type],
    card: backendTitleToCard(title) as MovieCard,
    onOpen: () => navigate('title', titleRouteParams(title.id, title.type)),
  })), [person, navigate]);
  const shownName = person?.name || name;

  return (
    <div className="person-page mx-auto max-w-[1600px] space-y-8 px-5 py-6 md:px-8 lg:px-12">
      <div className="flex min-w-0 items-center gap-4">
        <PageBackButton />
        <PersonPhoto photo={person?.photo} className="h-20 w-20 sm:h-28 sm:w-28" />
        <div className="min-w-0">
          <h1 className="type-section-title text-white [overflow-wrap:anywhere]">{shownName}</h1>
          {person?.knownFor ? <p className="type-secondary mt-1 text-white/60">{personRole(person.knownFor)}</p> : null}
        </div>
      </div>
      {person?.biography ? (
        <p className="type-body line-clamp-4 max-w-3xl text-white/70">{person.biography}</p>
      ) : null}

      {cards.length ? (
        <section aria-label={`Films and series with ${shownName}`}>
          <h2 className="type-row-title mb-4 text-white">Films and series</h2>
          <ul className="grid grid-cols-2 gap-x-3.5 gap-y-8 sm:grid-cols-3 sm:gap-x-4 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7">
            {cards.map((entry) => (
              <li key={entry.key} className="content-auto-card">
                <PosterCard movie={entry.card} label={entry.label} onPrefetch={prefetchTitle} onOpen={entry.onOpen} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {state.status === 'loading' ? <p className="type-body py-8 text-center text-white/65" role="status">Loading…</p> : null}
      {state.status === 'ready' && !cards.length ? <p className="type-body py-8 text-center text-white/65">No films or series found.</p> : null}
      {state.status === 'missing' ? <p className="type-body py-8 text-center text-white/75" role="alert">This person isn’t in the catalog.</p> : null}
      {state.status === 'failed' ? (
        <div className="type-body py-6 text-center text-white/85" role="alert">
          <p>Couldn’t load this page.</p>
          <button type="button" onClick={() => setAttempt((count) => count + 1)} className={`mt-4 ${ACTION_PRIMARY_CLASS}`}>Try again</button>
        </div>
      ) : null}
    </div>
  );
}
