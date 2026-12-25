import assert from "node:assert/strict";
import test from "node:test";

const { peopleLead, personRole, resultLabel } = await import("../../src/lib/search-label.ts");

test("labels name kind and format", () => {
  assert.equal(resultLabel({ sourceProvider: "anilist", format: "movie" }), "Anime movie");
  assert.equal(resultLabel({ sourceProvider: "anilist", format: "tv" }), "Anime");
  assert.equal(resultLabel({ sourceProvider: "tmdb", sourceKind: "tv", format: "tv" }), "Series");
  assert.equal(resultLabel({ sourceProvider: "tmdb", sourceKind: "movie", format: "movie" }), "Movie");
});

test("people lead the results unless the query names a title, or the person is a star", () => {
  const film = [{ title: "Timothee" }];
  assert.equal(peopleLead("Timothee", film, [{ popularity: 12 }]), true);
  assert.equal(peopleLead("severance", [{ title: "Severance" }], [{ popularity: 1.2 }]), false);
  assert.equal(peopleLead("nolan", [{ title: "Oppenheimer" }], [{ popularity: 1.5 }]), true);
  assert.equal(personRole("Acting"), "Actor");
  assert.equal(personRole("Sound"), "Sound");
});
