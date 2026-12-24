import test from 'node:test';
import assert from 'node:assert/strict';
import { uniqueRecentSearches } from '../../src/lib/recent-searches.ts';

test('recents collapse normalized title labels across IDs and kinds, keeping most recent', () => {
  const entries = [{kind:'movie',item:{id:1,title:'Severance'},searchedAt:1}, {kind:'tv',item:{id:2,title:' severance '},searchedAt:3}, {kind:'movie',item:{id:3,title:'Interstellar'},searchedAt:2}];
  assert.deepEqual(uniqueRecentSearches(entries).map(entry => entry.item.id), [2,3]);
  assert.equal(uniqueRecentSearches(entries,1).length,1);
});
