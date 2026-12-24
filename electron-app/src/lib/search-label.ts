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
