import assert from "node:assert/strict";
import test from "node:test";

const { resultLabel } = await import("../../src/lib/search-label.ts");

test("labels name kind and format", () => {
  assert.equal(resultLabel({ sourceProvider: "anilist", format: "movie" }), "Anime movie");
  assert.equal(resultLabel({ sourceProvider: "anilist", format: "tv" }), "Anime");
  assert.equal(resultLabel({ sourceProvider: "tmdb", sourceKind: "tv", format: "tv" }), "Series");
  assert.equal(resultLabel({ sourceProvider: "tmdb", sourceKind: "movie", format: "movie" }), "Movie");
});
