// Streams come over HTTP from the TorWatch server while the torrent is still
// downloading. A connection that stops delivering must not leave the video
// frozen with no sign of life: give up on it after a while and reconnect from
// the same position (2026-12-07: "stuck or buffering? can't tell").

const OPTIONS = [
  ["network-timeout", "20"],
  ["stream-lavf-o", "reconnect=1,reconnect_streamed=1,reconnect_on_network_error=1,reconnect_delay_max=5"],
  // Keep playing from what is already downloaded; resume 2s after a stall
  // once that much is buffered again.
  ["cache", "yes"],
  ["cache-pause-wait", "2"],
];

export function applyStreamOptions(handle) {
  if (typeof handle?.setOptionString !== "function") return;
  for (const [key, value] of OPTIONS) {
    try {
      handle.setOptionString(key, value);
    } catch (err) {
      console.warn(`[MPV] option ${key} not applied: ${err?.message || err}`);
    }
  }
}
