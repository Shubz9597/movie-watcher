import assert from "node:assert/strict";
import test from "node:test";

const { subtitleOffsetKey, savedSubtitleOffset, saveSubtitleOffset } = await import("../../src/lib/subtitle-offsets.ts");

function memory() {
  const map = new Map();
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)) };
}

const dune = { showKey: "tmdb:movie:693134", title: "Dune: Part Two" };
const sub = { url: "https://subs.example/en/123.srt" };

test("a subtitle's timing comes back for the same video and subtitle", () => {
  const storage = memory();
  const key = subtitleOffsetKey(dune, sub);
  saveSubtitleOffset(key, 6.6, storage);
  assert.equal(savedSubtitleOffset(key, storage), 6.6);
  assert.equal(savedSubtitleOffset(subtitleOffsetKey(dune, { url: "https://subs.example/en/999.srt" }), storage), null, "another subtitle starts at 0");
  assert.equal(savedSubtitleOffset(subtitleOffsetKey({ showKey: "tmdb:tv:1", episodeCode: "S01E02" }, sub), storage), null, "another video starts at 0");
});

test("episodes and embedded tracks are told apart; 0 forgets", () => {
  const storage = memory();
  const e1 = subtitleOffsetKey({ showKey: "tmdb:tv:1396", episodeCode: "S01E01" }, { embeddedTrack: 3 });
  const e2 = subtitleOffsetKey({ showKey: "tmdb:tv:1396", episodeCode: "S01E02" }, { embeddedTrack: 3 });
  saveSubtitleOffset(e1, -1.2, storage);
  assert.equal(savedSubtitleOffset(e1, storage), -1.2);
  assert.equal(savedSubtitleOffset(e2, storage), null);
  saveSubtitleOffset(e1, 0, storage);
  assert.equal(savedSubtitleOffset(e1, storage), null);
  assert.equal(subtitleOffsetKey(dune, { url: null, embeddedTrack: null }), null, "no subtitle, nothing to remember");
});
