// The last search, kept in memory until the app closes, so going back from a
// title (or opening search again) shows the same text, filter, results and
// scroll position instead of an empty box. Clearing the box, or tapping the
// Search tab while already on Search, starts over.

export type SearchFilter = 'all' | 'movie' | 'tv' | 'anime';

export type SearchSession<Results> = {
  query: string;
  filter: SearchFilter;
  /** Results of `resultsFor` (the trimmed query they answer). */
  resultsFor: string;
  results: Results | null;
  /** Scroll offset of the results list for `resultsFor`. */
  scrollTop: number;
};

export function createSearchSession<Results>() {
  let session: SearchSession<Results> = { query: '', filter: 'all', resultsFor: '', results: null, scrollTop: 0 };
  return {
    get: (): SearchSession<Results> => session,
    update(patch: Partial<SearchSession<Results>>): void {
      session = { ...session, ...patch };
    },
    clear(): void {
      session = { query: '', filter: 'all', resultsFor: '', results: null, scrollTop: 0 };
    },
    /** Cached results for this trimmed query, if they are the ones kept. */
    resultsOf(query: string): Results | null {
      return query && session.resultsFor === query ? session.results : null;
    },
    /** Saved scroll offset, only for the results it was measured on. */
    scrollOf(query: string): number {
      return query && session.resultsFor === query ? session.scrollTop : 0;
    },
  };
}

/** Sent when the Search tab is tapped while Search is already showing. */
export const SEARCH_RESET_EVENT = 'torwatch:search-reset';

// Desktop: the search window was open when a result was picked. Marked on that
// history entry so Back to it reopens the window (and only Back: a fresh visit
// to the same page is a new entry without the mark).
const REOPEN_MARK = 'torwatchSearchOpen';

type HistoryLike = Pick<History, 'state' | 'replaceState'>;

function markEntry(history: HistoryLike, open: boolean): void {
  const state = history.state && typeof history.state === 'object' ? history.state as Record<string, unknown> : {};
  if (Boolean(state[REOPEN_MARK]) === open) return;
  try {
    history.replaceState({ ...state, [REOPEN_MARK]: open }, '');
  } catch {
    // History state is a convenience: without it Back simply doesn't reopen.
  }
}

export function markSearchToReopen(history: HistoryLike = window.history): void {
  markEntry(history, true);
}

export function clearSearchReopen(history: HistoryLike = window.history): void {
  markEntry(history, false);
}

export function shouldReopenSearch(state: unknown): boolean {
  return Boolean(state && typeof state === 'object' && (state as Record<string, unknown>)[REOPEN_MARK]);
}
