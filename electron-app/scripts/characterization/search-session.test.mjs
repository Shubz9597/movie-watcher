import test from 'node:test';
import assert from 'node:assert/strict';
import { createSearchSession } from '../../src/lib/search-session.ts';

test('the last search is kept with its results and scroll until cleared', () => {
  const session = createSearchSession();
  session.update({ query: 'Naruto ', filter: 'anime' });
  session.update({ resultsFor: 'Naruto', results: ['a', 'b'], scrollTop: 640 });
  assert.equal(session.get().query, 'Naruto ');
  assert.equal(session.get().filter, 'anime');
  assert.deepEqual(session.resultsOf('Naruto'), ['a', 'b']);
  assert.equal(session.scrollOf('Naruto'), 640);
  // Another query's results and scroll are not reused.
  assert.equal(session.resultsOf('Bleach'), null);
  assert.equal(session.scrollOf('Bleach'), 0);
  assert.equal(session.resultsOf(''), null);
  session.clear();
  assert.equal(session.get().query, '');
  assert.equal(session.get().filter, 'all');
  assert.equal(session.resultsOf('Naruto'), null);
});
