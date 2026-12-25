// The label under a search result: its kind and format. Order and grouping
// come from the server.

export type SearchItemLike = {
  id: number;
  title: string;
  year?: number;
  sourceProvider?: 'tmdb' | 'anilist';
  sourceKind?: 'movie' | 'tv' | 'anime';
  format?: string;
};

const isAnime = (item: SearchItemLike) => item.sourceProvider === 'anilist' || item.sourceKind === 'anime';

export function resultLabel(item: SearchItemLike): string {
  const format = (item.format ?? '').toLowerCase();
  if (isAnime(item)) {
    if (format === 'movie') return 'Anime movie';
    if (format === 'ova') return 'Anime OVA';
    if (format === 'ona') return 'Anime ONA';
    if (format === 'special') return 'Anime special';
    return 'Anime';
  }
  return item.sourceKind === 'tv' || format === 'tv' ? 'Series' : 'Movie';
}

const ROLES: Record<string, string> = {
  Acting: 'Actor', Directing: 'Director', Writing: 'Writer', Production: 'Producer', Creator: 'Creator',
};

/** What someone is known for, as a role: "Acting" is an "Actor". */
export function personRole(knownFor: string | undefined): string {
  return knownFor ? ROLES[knownFor] ?? knownFor : '';
}

const STAR_POPULARITY = 3;

/** People lead the results, unless what was typed is a title's exact name
 *  ("severance"); a star still does ("timothee" is also a small 2021 film). */
export function peopleLead(query: string, titles: ReadonlyArray<{ title: string }>, people: ReadonlyArray<{ popularity?: number }>): boolean {
  const typed = query.trim().toLowerCase();
  return !titles.some((item) => item.title.toLowerCase() === typed)
    || people.some((person) => (person.popularity ?? 0) >= STAR_POPULARITY);
}
