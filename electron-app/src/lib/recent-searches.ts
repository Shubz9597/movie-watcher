// Normalization preserves non-Latin titles and sequel/season numbers.
function normalizeSearchText(value: string): string {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

// Recents are displayed as title labels. Collapse duplicate labels even when
// older clients saved the same title under different providers/media kinds.
export function uniqueRecentSearches<T extends { item: { title: string }; searchedAt: number }>(entries: T[], limit = 8): T[] {
  const seen = new Set<string>();
  return [...entries].sort((a, b) => b.searchedAt - a.searchedAt).filter(entry => {
    const key = normalizeSearchText(entry.item.title);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, limit);
}
