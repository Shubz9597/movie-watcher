// Fixture adapter (M1.2) — TEST-ONLY. It exists so the shared React slice
// can render deterministic states without a backend or Electron. It is
// activated ONLY by the browser development entry when the URL explicitly
// carries `fixtures=1`; no production entry imports it, and no code falls
// back to it silently. The fetch shim scopes itself to backend-URL paths so
// non-backend traffic (CDN artwork etc.) is untouched.
import type { PersonCredit } from '../lib/adapters/media';
import type { ConnectionConfig, DeviceStorage, DownloadsInventory, DownloadsPort, DownloadsStorage, ServerCompatibility } from './contracts.ts'
import { setBackendOrigin } from '../lib/connection-service.ts'

export type FixtureScenario = 'ok' | 'unreachable' | 'incompatible' | 'provider-failure';

export type FixtureTitle = {
  id: string;
  type: 'movie' | 'series' | 'anime';
  title: string;
  originalTitle?: string;
  year?: number;
  overview?: string;
  artwork?: Record<string, string>;
  providerIds?: Record<string, string>;
  imdbId?: string;
  mergedFrom?: string[];
  runtime?: number;
  genres?: string[];
  seasons?: Array<{ number: number; name?: string; episodeCount?: number; airDate?: string }>;
  tagline?: string;
  cast?: PersonCredit[];
  directors?: PersonCredit[];
  writers?: PersonCredit[];
  creators?: PersonCredit[];
  networks?: string[];
  trailer?: string;
};

const PEOPLE: Array<PersonCredit & { knownFor: string }> = [
  { id: 1190668, name: 'Timothée Chalamet', photo: 'https://image.tmdb.org/t/p/w185/dFxpwRpmzpVfP1zjluH68DeQhyj.jpg', knownFor: 'Acting' },
  { id: 505710, name: 'Zendaya', photo: 'https://image.tmdb.org/t/p/w185/3WdOloHpjtjL96uVOhFRRCcYSwq.jpg', knownFor: 'Acting' },
  { id: 137427, name: 'Denis Villeneuve', photo: 'https://image.tmdb.org/t/p/w185/433lXlkdMGXzrpwnKM4Ul1sln15.jpg', knownFor: 'Directing' },
];

const BASE_TITLES: FixtureTitle[] = [
  {
    id: 'anilist:154587',
    type: 'anime',
    title: 'Frieren: Beyond Journey\'s End',
    originalTitle: '葬送のフリーレン',
    year: 2023,
    overview: 'An elven mage reflects on mortality while retracing a hero\'s journey.',
    artwork: { poster: 'https://image.tmdb.org/t/p/w342/dqZENchTd7lp5zht7BdlqM7RBhD.jpg' },
    providerIds: { anilist: '154587', jikan: '52991' },
    imdbId: 'tt28015436',
    mergedFrom: ['anilist', 'jikan'],
    runtime: 25,
    genres: ['Animation', 'Adventure', 'Drama'],
    seasons: [{ number: 1, name: 'Season 1', episodeCount: 28, airDate: '2023-09-29' }],
  },
  {
    // M3.1.1: fixture canonical ids mirror the media-qualified server
    // identity (tmdb:movie:N / tmdb:tv:N) so the preview exercises the same
    // detail lookups as the real BFF.
    id: 'tmdb:movie:693134',
    type: 'movie',
    title: 'Dune: Part Two',
    year: 2024,
    overview: 'Paul Atreides unites with the Fremen while on a warpath of revenge.',
    artwork: { poster: 'https://image.tmdb.org/t/p/w342/1pdfLvkbY9ohJlCjQH2CZjjYVvJ.jpg' },
    providerIds: { tmdb: 'movie:693134' },
    mergedFrom: ['tmdb'],
    runtime: 167,
    genres: ['Science Fiction', 'Adventure'],
    tagline: 'Long live the fighters.',
    cast: [
      { id: 1190668, name: 'Timothée Chalamet', character: 'Paul Atreides', photo: PEOPLE[0].photo },
      { id: 505710, name: 'Zendaya', character: 'Chani', photo: PEOPLE[1].photo },
      { id: 933238, name: 'Rebecca Ferguson', character: 'Lady Jessica' },
      { id: 16851, name: 'Josh Brolin', character: 'Gurney Halleck' },
      { id: 86653, name: 'Austin Butler', character: 'Feyd-Rautha' },
      { id: 1373737, name: 'Florence Pugh', character: 'Princess Irulan' },
      { id: 543530, name: 'Dave Bautista', character: 'Glossu Rabban Harkonnen' },
      { id: 4690, name: 'Christopher Walken', character: 'Emperor Shaddam IV' },
    ],
    directors: [{ id: 137427, name: 'Denis Villeneuve', photo: PEOPLE[2].photo }],
    writers: [{ id: 137427, name: 'Denis Villeneuve' }, { id: 1035, name: 'Jon Spaihts' }],
    trailer: 'Way9Dexny3w',
  },
  {
    id: 'tmdb:tv:1396',
    type: 'series',
    title: 'Breaking Bad',
    year: 2008,
    overview: 'A chemistry teacher turns to making methamphetamine.',
    artwork: { poster: 'https://image.tmdb.org/t/p/w342/ggFHVNu6YYI5L9pCfOacjizRGt.jpg' },
    providerIds: { tmdb: 'tv:1396' },
    mergedFrom: ['tmdb'],
    runtime: 47,
    genres: ['Drama', 'Crime'],
    seasons: [{ number: 1, name: 'Season 1', episodeCount: 7 }],
  },
];

// Opt-in visual-review workload. Default characterization fixtures stay small.
// These are real catalog titles, rendered by the production page components.
const showcase = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('showcase') === '1';
const showcaseMovies: Array<[number, string, number, string]> = [
  [335984, 'Blade Runner 2049', 2017, 'gajva2L0rPYkEWjzgFlBXCAVBE5.jpg'],
  [157336, 'Interstellar', 2014, 'gEU2QniE6E77NI6lCU6MxlNBvIx.jpg'],
  [872585, 'Oppenheimer', 2023, 'ptpr0kGAckfQkJeJIt8st5dglvd.jpg'],
  [569094, 'Spider-Man: Across the Spider-Verse', 2023, '8Vt6mWEReuy4Of61Lnj5Xj704m8.jpg'],
  [438631, 'Dune', 2021, 'd5NXSklXo0qyIYkgV94XAgMIckC.jpg'],
  [545611, 'Everything Everywhere All at Once', 2022, 'w3LxiVYdWWRvEVdn5RYq6jIqkb1.jpg'],
  [27205, 'Inception', 2010, 'oYuLEt3zVCKq57qu2F8dT7NIa6f.jpg'],
];
const showcaseShows: Array<[number, 'series' | 'anime', string, number, string]> = [
  [66732, 'series', 'Stranger Things', 2016, '49WJfeN0moxb9IPfGn8AIqMGskD.jpg'],
  [100088, 'series', 'The Last of Us', 2023, 'uKvVjHNqB5VmOrdxqAt2F7J78ED.jpg'],
  [87108, 'series', 'Chernobyl', 2019, 'hlLXt2tOPT6RRnjiUmoxyG1LTFi.jpg'],
  [95396, 'series', 'Severance', 2022, 'lFf6LLrQjYldcZItzOkGmMMigP7.jpg'],
  [1399, 'series', 'Game of Thrones', 2011, '1XS1oqL89opfnbLl8WnZY1O1uJx.jpg'],
  [94605, 'series', 'Arcane', 2021, 'fqldf2t8ztc9aiwn3k6mlX3tvRT.jpg'],
  [1429, 'anime', 'Attack on Titan', 2013, 'hTP1DtLGFamjfu8WqjnuQdP1n4i.jpg'],
  [95479, 'anime', 'Jujutsu Kaisen', 2020, 'fHpKWq9ayzSk8nSwqRuaAUemRKh.jpg'],
  [85937, 'anime', 'Demon Slayer', 2019, 'xUfRZu2mi8jH6SzQEJGP6tjBuYj.jpg'],
  [30991, 'anime', 'Cowboy Bebop', 1998, 'xDiXDfZwC6XYC6fxHI1jl3A3Ill.jpg'],
  [114410, 'anime', 'Chainsaw Man', 2022, 'npdB6eFzizki0WaZ1OvKcJrWe97.jpg'],
  [37854, 'anime', 'One Piece', 1999, 'cMD9Ygz11zjJzAovURpO75Qg7rT.jpg'],
];
const BB_STILL = 'https://images.metahub.space/background/medium/tt0903747/img';
const SHOWCASE_EPISODES: Record<string, Array<[string, string, string]>> = {
  'tmdb:tv:1396': [
    ['Pilot', 'When an unassuming high school chemistry teacher discovers he has a rare form of lung cancer, he decides to team up with a former student and create a top of the line crystal meth in a used RV, to provide for his family once he is gone.', BB_STILL],
    ['Cat\'s in the Bag...', 'Walt and Jesse attempt to tie up loose ends. The desperate situation gets more complicated with the flip of a coin. Walt\'s wife, Skyler, becomes suspicious of Walt\'s strange behavior.', BB_STILL],
    ['...And the Bag\'s in the River', 'Walter fights with Jesse over his drug use, causing him to leave Walter alone with their captive, Krazy-8. Meanwhile, Hank has a scared-straight moment with Walter Jr. after his drug use.', BB_STILL],
    ['Cancer Man', 'Walter finally tells his family that he has been stricken with cancer. Meanwhile, the DEA believes Albuquerque has a new, big time player to worry about.', BB_STILL],
    ['Gray Matter', 'Walter and Skyler attend a former colleague\'s party. Jesse tries to free himself from the drugs, while Skyler organizes an intervention.', BB_STILL],
    ['Crazy Handful of Nothin\'', 'The side effects of chemo begin to plague Walt. Meanwhile, the DEA rounds up suspected dealers.', BB_STILL],
    ['A No-Rough-Stuff-Type Deal', 'Walter accepts his new identity as a drug dealer after a PTA meeting. Elsewhere, Jesse decides to put his aunt\'s house on the market and Skyler is the recipient of a baby shower.', BB_STILL],
  ],
};
const TITLES: FixtureTitle[] = showcase ? [
  ...BASE_TITLES.map((title) => title.type === 'movie' ? {
    ...title,
    overview: 'Paul Atreides unites with Chani and the Fremen while seeking revenge against the conspirators who destroyed his family. A choice between love and the fate of the universe awaits.',
    artwork: { ...title.artwork, background: 'https://images.metahub.space/background/medium/tt15239678/img', logo: 'https://image.tmdb.org/t/p/w500/eYvF1LhPKuoBxOAmWjFTAK7EPWl.png' },
  } : title.id === 'tmdb:tv:1396' ? {
    ...title,
    overview: 'Walter White, a New Mexico chemistry teacher, is diagnosed with Stage III cancer and given a prognosis of only two years left to live. He becomes filled with a sense of fearlessness and an unrelenting desire to secure his family\'s financial future at any cost.',
    imdbId: 'tt0903747',
    artwork: { ...title.artwork, background: BB_STILL, logo: 'https://image.tmdb.org/t/p/w500/chw44B2VnLha8iiTdyZcIW0ZELC.png' },
  } : title),
  ...showcaseMovies.map(([id, title, year, poster]): FixtureTitle => ({
    id: `tmdb:movie:${id}`, type: 'movie', title, year,
    artwork: { poster: `https://image.tmdb.org/t/p/w342/${poster}` },
    providerIds: { tmdb: `movie:${id}` }, mergedFrom: ['tmdb'],
  })),
  ...showcaseShows.map(([id, type, title, year, poster]): FixtureTitle => ({
    id: `tmdb:tv:${id}`, type, title, year,
    artwork: { poster: `https://image.tmdb.org/t/p/w342/${poster}` },
    providerIds: { tmdb: `tv:${id}` }, mergedFrom: ['tmdb'],
  })),
] : BASE_TITLES;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

// Per-title torrent-search call counts backing the deterministic WF06
// fixture sets: call 1 = original set, call 2 = set without its first
// entry, later calls alternate two single-row sets (source-disappearance
// flows stay reproducible).
const torrentSearchCounts = new Map<string, number>();

// Showcase: release names as real indexers list them.
const SHOWCASE_TORRENTS = [
  { title: 'Dune.Part.Two.2024.2160p.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-FLUX', sizeBytes: 19_756_849_152, seeders: 412, leechers: 38, magnetUri: 'magnet:?xt=urn:btih:6666666666666666666666666666666666666666', infoHash: '6666666666666666666666666666666666666666', indexer: 'TorrentGalaxy', publishDate: '2024-05-14T00:00:00Z' },
  { title: 'Dune.Part.Two.2024.1080p.BluRay.x264-SPARKS', sizeBytes: 2_147_483_648, seeders: 128, leechers: 14, magnetUri: 'magnet:?xt=urn:btih:7777777777777777777777777777777777777777', infoHash: '7777777777777777777777777777777777777777', indexer: 'YTS', publishDate: '2024-05-21T00:00:00Z' },
  { title: 'Dune.Part.Two.2024.720p.WEBRip.x264.AAC-YIFY', sizeBytes: 1_288_490_189, seeders: 96, magnetUri: 'magnet:?xt=urn:btih:8888888888888888888888888888888888888888', infoHash: '8888888888888888888888888888888888888888', indexer: 'YTS', publishDate: '2024-05-15T00:00:00Z' },
];
const TORRENT_SETS = {
  original: [
    {
      title: 'Some.Movie.2024.1080p.BluRay.x264-GROUPNAMEWITHLONGTAGS[rarbg]/Release.Folder/Some.Movie.2024.1080p.BluRay.x264-GROUPNAMEWITHLONGTAGS.mkv',
      sizeBytes: 2147483648,
      seeders: 128,
      leechers: 14,
      magnetUri: 'magnet:?xt=urn:btih:1111111111111111111111111111111111111111',
      infoHash: '1111111111111111111111111111111111111111',
      indexer: 'Example tracker',
      publishDate: '2024-04-02T00:00:00Z',
    },
    {
      title: 'Another.Release.2160p.WEB-DL.DDP5.1.Atmos.HDR.HEVC-ANOTHERGROUP',
      sizeBytes: 15461882265,
      seeders: 42,
      magnetUri: 'magnet:?xt=urn:btih:2222222222222222222222222222222222222222',
      infoHash: '2222222222222222222222222222222222222222',
      indexer: 'Example tracker',
      publishDate: '2024-04-10T00:00:00Z',
    },
    {
      title: 'Third.Source.720p.HDTV.x264-SHORT',
      magnetUri: 'magnet:?xt=urn:btih:3333333333333333333333333333333333333333',
      infoHash: '3333333333333333333333333333333333333333',
    },
  ],
  withoutFirst: [
    {
      title: 'Another.Release.2160p.WEB-DL.DDP5.1.Atmos.HDR.HEVC-ANOTHERGROUP',
      sizeBytes: 15461882265,
      seeders: 42,
      magnetUri: 'magnet:?xt=urn:btih:2222222222222222222222222222222222222222',
      infoHash: '2222222222222222222222222222222222222222',
      indexer: 'Example tracker',
      publishDate: '2024-04-10T00:00:00Z',
    },
    {
      title: 'Third.Source.720p.HDTV.x264-SHORT',
      magnetUri: 'magnet:?xt=urn:btih:3333333333333333333333333333333333333333',
      infoHash: '3333333333333333333333333333333333333333',
    },
  ],
  replacementA: [
    {
      title: 'Replacement.Release.1080p.BluRay.x264-NEWGROUP',
      sizeBytes: 3221225472,
      seeders: 77,
      magnetUri: 'magnet:?xt=urn:btih:4444444444444444444444444444444444444444',
      infoHash: '4444444444444444444444444444444444444444',
      indexer: 'Example tracker',
      publishDate: '2024-05-01T00:00:00Z',
    },
  ],
  replacementB: [
    {
      title: 'Reissued.Pack.720p.HDTV.x264-OTHERGROUP',
      seeders: 12,
      magnetUri: 'magnet:?xt=urn:btih:5555555555555555555555555555555555555555',
      infoHash: '5555555555555555555555555555555555555555',
      indexer: 'Example tracker',
      publishDate: '2024-05-20T00:00:00Z',
    },
  ],
};

export function fixtureFetch(scenario: FixtureScenario): typeof fetch {
  return async (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.includes('/v1/') && !url.includes('/v2/')) {
      return jsonResponse({ error: { code: 'fixture_out_of_scope', message: `fixture shim does not serve ${url}` } }, 404);
    }
    switch (scenario) {
      case 'unreachable':
        throw new TypeError('fixture: network unreachable');
      case 'incompatible':
        if (url.includes('/v1/version')) {
          return jsonResponse({ serverVersion: '0.0.1-old', protocolVersion: 0, supportedProtocolRange: [0, 0], capabilities: [] });
        }
        return jsonResponse({ error: { code: 'unsupported_protocol', message: 'fixture' } }, 400);
      case 'provider-failure':
        if (url.includes('/v1/version')) {
          return jsonResponse({ serverVersion: 'fixture', protocolVersion: 1, supportedProtocolRange: [1, 1], capabilities: ['catalog.bff.v2'] });
        }
        return jsonResponse({ error: { code: 'providers_unavailable', message: 'all catalog providers failed', degradedProviders: ['tmdb', 'anilist'] } }, 503);
      default:
        break;
    }
    if (url.includes('/v1/version')) {
      return jsonResponse({ serverVersion: 'fixture', protocolVersion: 1, supportedProtocolRange: [1, 1], capabilities: ['catalog.bff.v2', 'leases.shared', 'progress.serverOrdered'] });
    }
    // Stremio sync (Settings): ?stremio=linked|signed-out shows a linked
    // account; linking in the preview always succeeds.
    if (url.includes('/v1/stremio')) {
      const flag = new URLSearchParams(window.location.search).get('stremio');
      const account = {
        email: 'viewer@example.com',
        linkedAt: new Date(Date.now() - 86_400_000).toISOString(),
        lastSyncAt: new Date(Date.now() - 4 * 60_000).toISOString(),
        lastError: flag === 'signed-out' ? 'stremio session ended' : '',
        imported: 12,
        pushEnabled: flag === 'pushing',
        lastPushAt: flag === 'pushing' ? new Date(Date.now() - 60_000).toISOString() : null,
        pushed: flag === 'pushing' ? 5 : 0,
      };
      if (url.includes('/v1/stremio/push')) return jsonResponse({ linked: true, account: { ...account, pushEnabled: !account.pushEnabled } });
      const pending = { code: 'K10N', link: 'https://link.stremio.com/K10N', expiresAt: new Date(Date.now() + 600_000).toISOString() };
      if (url.includes('/v1/stremio/unlink')) return jsonResponse({ linked: false });
      if (url.includes('/v1/stremio/link/start')) return jsonResponse({ linked: false, pending });
      if (url.includes('/v1/stremio/link/cancel')) return jsonResponse({ linked: false });
      if (flag === 'pending') return jsonResponse({ linked: false, pending });
      if (flag === 'expired') return jsonResponse({ linked: false, pending: { ...pending, expired: true } });
      if (url.includes('/v1/stremio/link') || url.includes('/v1/stremio/sync')) {
        return jsonResponse({ linked: true, account: { ...account, lastError: '', lastSyncAt: new Date().toISOString() } });
      }
      return jsonResponse(flag === 'linked' || flag === 'signed-out' || flag === 'pushing' ? { linked: true, account } : { linked: false });
    }
    // Deterministic continue-watching rows consumed by the real
    // continue-service (enrichment resolves through the fixture details).
    // Recommendations that learn (recommendation-feedback.ts).
    if (url.includes('/v2/recommendations/seen')) return new Response(null, { status: 204 });
    if (url.includes('/v2/recommendations/feedback')) return jsonResponse({ ok: true });
    if (url.includes('/v2/recommendations/stats')) {
      return jsonResponse({ days: 30, shown: 46, opened: 9, saved: 3, started: 4, finished: 2, notInterested: 5,
        model: { samples: 38, positives: 11, trainedAt: '2026-11-13T06:00:00Z', auc: 0.81 } });
    }
    if (url.includes('/v1/continue/dismiss')) {
      return jsonResponse({ ok: true });
    }
    if (url.includes('__fixture_reset_torrents')) {
      // Harness-only control endpoint: restarts the per-title torrent
      // sequences so capture groups are deterministic.
      torrentSearchCounts.clear();
      return jsonResponse({ ok: true });
    }
    // WF06 source-sheet fixtures, deterministic per requested title: call 1
    // serves the full set, call 2 the set without its first entry, and later
    // calls alternate two single-row sets — making the select → refresh →
    // source-disappearance flow reproducible (M2.3).
    if (url.includes('/v1/torrents/search')) {
      const titleKey = 'fixture-title';
      const call = (torrentSearchCounts.get(titleKey) ?? 0) + 1;
      torrentSearchCounts.set(titleKey, call);
      const results = call === 1
        ? (showcase ? SHOWCASE_TORRENTS : TORRENT_SETS.original)
        : call === 2
          ? TORRENT_SETS.withoutFirst
          : (call % 2 === 1 ? TORRENT_SETS.replacementA : TORRENT_SETS.replacementB);
      return jsonResponse({ results });
    }
    if (url.includes('/v1/resume/source')) {
      return jsonResponse({ found: false, reason: 'saved_source_missing' });
    }
    if (url.includes('/v1/continue')) {
      return jsonResponse([
        { seriesId: 'tmdb:movie:693134', season: 0, episode: 0, position_s: 3900, duration_s: 10020, percent: 39, updated_at: '2026-09-06T12:00:00Z', sourceAvailable: true, sourceName: 'Fixture source' },
        { seriesId: 'tmdb:tv:1396', season: 1, episode: 4, position_s: 600, duration_s: 2820, percent: 21, updated_at: '2026-09-06T11:00:00Z', sourceAvailable: true, sourceName: 'Fixture source' },
        { seriesId: 'anilist:154587', season: 1, episode: 9, position_s: 300, duration_s: 1500, percent: 20, updated_at: '2026-09-06T10:00:00Z', sourceAvailable: true, sourceName: 'Fixture source' },
      ]);
    }
    const personId = url.match(/\/v2\/catalog\/people\/(\d+)/)?.[1];
    if (personId) {
      const person = PEOPLE.find((entry) => String(entry.id) === personId);
      return person
        ? jsonResponse({ ...person, titles: TITLES.filter((t) => t.type === 'movie') })
        : jsonResponse({ error: { code: 'person_not_found', message: 'fixture' } }, 404);
    }
    if (url.includes('/v2/catalog/people')) {
      const query = (new URL(url, 'http://fixture.local').searchParams.get('q') ?? '').toLowerCase();
      return jsonResponse({ query, results: PEOPLE.filter((entry) => entry.name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().includes(query)).map((entry) => ({ ...entry, popularity: 12 })) });
    }
    if (url.includes('/v2/catalog/search')) {
      // Honor the contracted type filter; fixture queries are deterministic
      // (the q parameter does not narrow fixture rows).
      const type = new URL(url, 'http://fixture.local').searchParams.get('type') ?? 'all';
      const rows = type === 'all' ? TITLES : TITLES.filter((t) => t.type === type);
      return jsonResponse({ query: url, total: rows.length, results: rows, degraded: false, degradedProviders: [] });
    }
    // Showcase: Breaking Bad watched to S1 E3, E4 a fifth of the way in.
    if (url.includes('/v1/watched')) {
      const seriesId = new URL(url, 'http://fixture.local').searchParams.get('seriesId') ?? '';
      const now = Math.floor(Date.now() / 1000);
      const items = showcase && seriesId.includes('1396')
        ? [1, 2, 3].map((episode) => ({ season: 1, episode, percent: 100, watched: true, updated_at: now - 86400 + episode }))
          .concat([{ season: 1, episode: 4, percent: 21, watched: false, updated_at: now - 3600 }])
        : [];
      return jsonResponse({ items });
    }
    if (url.includes('/v2/catalog/sections')) {
      return jsonResponse({ id: 'fixture', kind: 'provider', titleIds: TITLES.map((t) => t.id), results: TITLES, degraded: false, degradedProviders: [] });
    }
    const detail = url.match(/\/v2\/catalog\/titles\/([^/]+?)(?:\/episodes)?(?:\?|$)/);
    if (url.includes('/episodes')) {
      const id = decodeURIComponent(detail?.[1] ?? '');
      const title = TITLES.find((t) => t.id === id);
      const count = title?.seasons?.[0]?.episodeCount ?? 0;
      // Showcase: real episode names and descriptions for the visual review.
      const real = showcase ? SHOWCASE_EPISODES[id] : undefined;
      return jsonResponse({
        titleId: id,
        season: 1,
        episodes: Array.from({ length: count }, (_, index) => ({
          id: `${id}:1:${index + 1}`,
          season: 1,
          episode: index + 1,
          title: real?.[index]?.[0] ?? `Episode ${index + 1}`,
          ...(real?.[index] ? { overview: real[index][1], still: real[index][2], duration_s: 47 * 60 } : {}),
          airDate: '2023-09-29',
        })),
        degraded: false,
        degradedProviders: [],
      });
    }
    if (detail) {
      const id = decodeURIComponent(detail[1]);
      const title = TITLES.find((t) => t.id === id);
      if (!title) {
        return jsonResponse({ error: { code: 'title_not_found', message: 'fixture' } }, 404);
      }
      return jsonResponse({ ...title, ratings: { imdb: { rating: 8.9, votes: 1000 } } });
    }
    return jsonResponse({ error: { code: 'fixture_unmatched', message: url } }, 404);
  };
}

export class FixtureConnection implements ConnectionConfig {
  scenario: FixtureScenario;
  constructor(scenario: FixtureScenario = 'ok') {
    this.scenario = scenario;
  }
  async loadOrigin(): Promise<string> {
    return 'fixture://local';
  }
  async saveOrigin(): Promise<string> {
    return 'fixture://local';
  }
  async check(): Promise<ServerCompatibility> {
    // Mirror the real adapter's states without a network: the scenario is
    // the state, chosen explicitly by the development entry.
    if (this.scenario === 'unreachable') {
      return { status: 'unreachable', origin: 'fixture://local', message: 'Fixture scenario: the server could not be reached.' };
    }
    if (this.scenario === 'incompatible') {
      return { status: 'incompatible', origin: 'fixture://local', message: 'Fixture scenario: server protocol range [0,0] does not overlap the client range [1,1].' };
    }
    return { status: 'ready', origin: 'fixture://local', serverVersion: 'fixture', supportedProtocolRange: [1, 1] };
  }
  subscribe(): () => void {
    return () => undefined;
  }
}

export class FixtureStorage implements DeviceStorage {
  lastError: string | null = null;
  private values = new Map<string, string>();
  getClientId(): string {
    if (!this.values.has('clientId')) this.values.set('clientId', '00000000-0000-4000-8000-000000000001');
    return this.values.get('clientId')!;
  }
  getPreference(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setPreference(key: string, value: string): void {
    this.values.set(key, value);
  }
}

// Fixture downloads (offline-downloads C): TEST-ONLY local inventory for the
// WF05/WF06 preview surfaces, activated only by the explicit
// ?downloads=<scenario> fixture parameter. Production entries never import
// this; a normal browser must not imply it can save files offline.
export class FixtureDownloads implements DownloadsPort {
  private readonly mode: 'items' | 'empty' | 'storage-error';
  private readonly removed = new Set<string>();
  constructor(mode: 'items' | 'empty' | 'storage-error' = 'items') {
    this.mode = mode;
  }
  async remove(downloadId: string): Promise<void> {
    this.removed.add(downloadId);
  }
  async storage(): Promise<DownloadsStorage> {
    return { usedBytes: 2_629_828_608, freeBytes: 51_539_607_552 };
  }
  async inventory(): Promise<DownloadsInventory> {
    const snapshot = await this.snapshot();
    return { ...snapshot, items: snapshot.items.filter((item) => !this.removed.has(item.downloadId)) };
  }
  private async snapshot(): Promise<DownloadsInventory> {
    if (this.mode === 'storage-error') {
      return { available: true, unreadable: true, items: [] };
    }
    if (this.mode === 'empty') {
      return { available: true, unreadable: false, items: [] };
    }
    return {
      available: true,
      unreadable: false,
      items: [
        {
          downloadId: 'fixture-download-1',
          title: 'Dune: Part Two',
          subtitle: '1080p',
          posterUrl: 'https://image.tmdb.org/t/p/w342/1pdfLvkbY9ohJlCjQH2CZjjYVvJ.jpg',
          state: 'ready',
          transferState: 'ready',
          receivedBytes: 2147483648,
          sizeBytes: 2147483648,
        },
        {
          downloadId: 'fixture-download-2',
          title: 'Breaking Bad',
          subtitle: 'S1 E4',
          seriesId: 'tmdb:tv:1396',
          season: 1,
          episode: 4,
          posterUrl: 'https://image.tmdb.org/t/p/w342/ggFHVNu6YYI5L9pCfOacjizRGt.jpg',
          state: 'ready',
          transferState: 'ready',
          receivedBytes: 482344960,
          sizeBytes: 482344960,
        },
        {
          downloadId: 'fixture-download-5',
          title: 'Breaking Bad',
          subtitle: 'S1 E5',
          seriesId: 'tmdb:tv:1396',
          season: 1,
          episode: 5,
          posterUrl: 'https://image.tmdb.org/t/p/w342/ggFHVNu6YYI5L9pCfOacjizRGt.jpg',
          state: 'ready',
          transferState: 'downloading',
          receivedBytes: 157286400,
          sizeBytes: 471859200,
          bytesPerSecond: 5242880,
          etaSeconds: 60,
        },
        {
          // Waiting behind E5: nothing received yet.
          downloadId: 'fixture-download-6',
          title: 'Breaking Bad',
          subtitle: 'S1 E6',
          seriesId: 'tmdb:tv:1396',
          season: 1,
          episode: 6,
          posterUrl: 'https://image.tmdb.org/t/p/w342/ggFHVNu6YYI5L9pCfOacjizRGt.jpg',
          state: 'ready',
          transferState: 'queued',
          receivedBytes: 0,
          sizeBytes: 2040109466,
        },
        {
          downloadId: 'fixture-download-3',
          title: 'Frieren: Beyond Journey\'s End',
          subtitle: 'S1 E9',
          seriesId: 'anilist:154587',
          season: 1,
          episode: 9,
          posterUrl: 'https://image.tmdb.org/t/p/w342/dqZENchTd7lp5zht7BdlqM7RBhD.jpg',
          state: 'ready',
          transferState: 'downloading',
          receivedBytes: 325058560,
          sizeBytes: 524288000,
          bytesPerSecond: 7340032,
          etaSeconds: 28,
          waitingForServer: true,
        },
        {
          downloadId: 'fixture-download-4',
          title: 'Interstellar',
          subtitle: '1080p',
          posterUrl: 'https://image.tmdb.org/t/p/w342/gEU2QniE6E77NI6lCU6MxlNBvIx.jpg',
          state: 'needs-repair',
          transferState: 'failed',
          receivedBytes: 528482304,
          sizeBytes: 1610612736,
          repairReason: 'Download interrupted',
        },
      ],
    };
  }
}

// installFixtureAdapter wires the explicit fixture state: it replaces the
// shared origin (so buildBackendUrl stays consistent) and installs the
// scenario fetch shim on globalThis for the page lifetime. A `resetTorrents`
// URL flag clears the per-title torrent sequence counters at install time so
// capture/interaction pages start from the first payload deterministically.
export function installFixtureAdapter(scenario: FixtureScenario): void {
  setBackendOrigin('http://fixture.local');
  if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('resetTorrents')) {
    torrentSearchCounts.clear();
  }
  const original = globalThis.fetch.bind(globalThis);
  const shim = fixtureFetch(scenario);
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith('http://fixture.local')) {
      const rewritten = url.replace('http://fixture.local', '');
      return shim(rewritten, init);
    }
    return original(input, init);
  }) as typeof fetch;
}
