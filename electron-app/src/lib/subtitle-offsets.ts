// The subtitle timing the viewer set for a video, remembered per subtitle:
// picking the same subtitle for the same video again starts at that offset
// instead of 0, so a subtitle that runs 6.6s early is fixed once.

const KEY = 'torwatch_subtitle_offsets_v1';
const LIMIT = 200;

type Stored = Record<string, { s: number; at: number }>;

/** Which subtitle of which video, or null when no subtitle shows. */
export function subtitleOffsetKey(
  video: { showKey?: string | null; episodeCode?: string | null; title?: string | null },
  subtitle: { url?: string | null; embeddedTrack?: number | null },
): string | null {
  const show = video.showKey || (video.title ? `title:${video.title}` : '');
  if (!show) return null;
  const which = subtitle.url ? `url:${subtitle.url}` : Number.isInteger(subtitle.embeddedTrack) ? `track:${subtitle.embeddedTrack}` : '';
  if (!which) return null;
  return `${show}|${video.episodeCode || '-'}|${which}`;
}

function read(storage: Pick<Storage, 'getItem'>): Stored {
  try {
    const value = JSON.parse(storage.getItem(KEY) || 'null');
    return value && typeof value === 'object' ? value as Stored : {};
  } catch {
    return {};
  }
}

export function savedSubtitleOffset(key: string | null, storage: Pick<Storage, 'getItem'> = window.localStorage): number | null {
  if (!key) return null;
  const entry = read(storage)[key];
  return entry && Number.isFinite(entry.s) ? entry.s : null;
}

/** Remembers the offset (0 forgets it); keeps the most recent LIMIT. */
export function saveSubtitleOffset(
  key: string | null, seconds: number,
  storage: Pick<Storage, 'getItem' | 'setItem'> = window.localStorage, now = Date.now(),
): void {
  if (!key || !Number.isFinite(seconds)) return;
  const all = read(storage);
  if (Math.abs(seconds) < 0.05) delete all[key];
  else all[key] = { s: Math.round(seconds * 10) / 10, at: now };
  const kept = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, LIMIT);
  try {
    storage.setItem(KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    // Without storage the offset is simply not remembered.
  }
}
