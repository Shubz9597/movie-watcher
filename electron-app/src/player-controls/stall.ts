// Is the video waiting? mpv reports "paused for cache" only once its own
// buffer runs dry; a stream that stops mid-read, or a seek into a part not
// downloaded yet, just leaves the clock standing still. Playing (not paused,
// not at the end) with the clock not moving counts as waiting too.

export type StallClock = { time: number; at: number };

export const STALL_AFTER_MS = 900;

export function trackStall(
  clock: StallClock | null,
  sample: { time?: number; paused?: boolean; eofReached?: boolean; buffering?: boolean },
  now: number,
): { clock: StallClock; waiting: boolean } {
  const time = Number(sample.time) || 0;
  const moving = !clock || Math.abs(time - clock.time) > 0.04;
  if (sample.paused || sample.eofReached || moving) {
    return { clock: { time, at: now }, waiting: Boolean(sample.buffering) && !sample.paused };
  }
  return { clock, waiting: Boolean(sample.buffering) || now - clock.at >= STALL_AFTER_MS };
}
