// The desktop subtitle look: white sans-serif text with a thin dark outline
// and a soft shadow, no box (2026-12-07: the see-through black box looked
// heavy on a big screen). mpv draws it; plain-dialogue ASS tracks are forced
// into it, styled ones (signs, karaoke) keep their author's styling.
//
// Option names changed in mpv 0.38 (sub-border-* became sub-outline-*):
// newer names are tried first.

export const DEFAULT_SUBTITLE_SIZE = 34; // mpv units: 720 = the window height
const DEFAULT_MARGIN = 22;

function setter(handle) {
  return (key, value) => {
    try {
      handle.setOptionString(key, String(value));
      return true;
    } catch {
      return false;
    }
  };
}

export function applySubtitleLook(handle) {
  if (typeof handle?.setOptionString !== "function") return;
  const set = setter(handle);
  set("sub-font", "Segoe UI Semibold"); // falls back to the default sans-serif
  set("sub-bold", "no");
  set("sub-color", "#FFFFFFFF");
  set("sub-font-size", String(DEFAULT_SUBTITLE_SIZE));
  set("sub-margin-y", String(DEFAULT_MARGIN));
  set("sub-border-style", "outline-and-shadow");
  set("sub-back-color", "#00000000");
  if (!set("sub-outline-color", "#E6000000")) set("sub-border-color", "#E6000000");
  if (!set("sub-outline-size", "2")) set("sub-border-size", "2");
  set("sub-shadow-color", "#99000000");
  set("sub-shadow-offset", "1.5");
  set("sub-blur", "0.4");
}

/** Size (mpv units), the bottom margin (mpv units; above the controls while
 *  they show) and whether the current ASS track takes the box. */
export function applySubtitleLayout(handle, { size, marginY, boxAss } = {}) {
  if (typeof handle?.setOptionString !== "function") return { ok: false };
  const set = setter(handle);
  const clamp = (value, low, high, fallback) => {
    const number = Number(value);
    return Number.isFinite(number) ? Math.round(Math.min(high, Math.max(low, number))) : fallback;
  };
  if (size !== undefined) set("sub-font-size", String(clamp(size, 20, 72, DEFAULT_SUBTITLE_SIZE)));
  if (marginY !== undefined) set("sub-margin-y", String(clamp(marginY, 0, 300, DEFAULT_MARGIN)));
  if (boxAss !== undefined) set("sub-ass-override", boxAss ? "force" : "scale");
  return { ok: true };
}
