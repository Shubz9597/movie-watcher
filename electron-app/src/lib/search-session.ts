// The last search, kept in memory until the app closes, so going back from a
// title (or opening search again) shows the same text, results and scroll
// position instead of an empty box (phone and desktop alike). Clearing the box, or tapping the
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

/** Sent by Ctrl+K / the header search box: focus the box, text selected. */
export const SEARCH_FOCUS_EVENT = 'torwatch:search-focus';
