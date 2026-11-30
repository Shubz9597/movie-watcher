// The Windows downloader (electron/downloads) against a small server that
// behaves like TorWatch's: a manifest that is first "still preparing", then
// files served with HTTP Range.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { DownloadStore } from '../electron/downloads/download-store.js';
import { DownloadEngine, manifestAssets, partRanges } from '../electron/downloads/download-engine.js';

const sha = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

function server({ video, subtitle, preparing = 1, dropFirstRange = false }) {
  let manifestCalls = 0;
  let dropped = false;
  const ranges = [];
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.endsWith('/manifest')) {
      manifestCalls += 1;
      if (manifestCalls <= preparing) {
        res.writeHead(202).end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        manifestVersion: 1,
        video: { path: '/v1/downloads/jobs/job-1/video', sizeBytes: video.length, sha256: sha(video) },
        subtitles: [{ lang: 'en', path: '/v1/downloads/jobs/job-1/sub-en', sizeBytes: subtitle.length, sha256: sha(subtitle) }],
      }));
      return;
    }
    const body = url.pathname.endsWith('/video') ? video : url.pathname.endsWith('/sub-en') ? subtitle : null;
    if (!body || url.searchParams.get('clientId') !== 'client-1') {
      res.writeHead(404).end();
      return;
    }
    const match = /bytes=(\d+)-(\d+)/.exec(req.headers.range || '');
    const first = match ? Number(match[1]) : 0;
    const last = match ? Number(match[2]) : body.length - 1;
    ranges.push(`${first}-${last}`);
    res.writeHead(match ? 206 : 200, { 'Content-Length': last - first + 1 });
    if (dropFirstRange && !dropped && first === 0) {
      // The connection drops half way: the next attempt resumes.
      dropped = true;
      res.write(body.subarray(first, first + 1000));
      setTimeout(() => res.destroy(), 100);
      return;
    }
    res.end(body.subarray(first, last + 1));
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ srv, ranges, origin: `http://127.0.0.1:${srv.address().port}` })));
}

async function until(check, ms = 10_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('timed out');
}

function setup(origin) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tw-downloads-'));
  const store = new DownloadStore(root);
  const engine = new DownloadEngine(store, { retryBaseMs: 10 });
  engine.enqueue({
    downloadId: 'job-1', instanceId: 'i-1', origin, clientId: 'client-1', seriesId: 'tmdb:tv:1', season: 1, episode: 2,
    title: 'Pilot', posterUrl: '', subtitleLabel: 'S1 E2', assets: [],
  });
  return { root, store, engine };
}

test('waits for the server, downloads, checks and moves the files into ready/', async () => {
  const video = crypto.randomBytes(300_000);
  const subtitle = Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nHello\n');
  const { srv, origin } = await server({ video, subtitle, preparing: 2 });
  const { root, store, engine } = setup(origin);
  engine.start();
  try {
    await until(() => store.get('job-1')?.state === 'ready');
    const files = store.readyFiles('job-1');
    assert.deepEqual(fs.readFileSync(files.videoPath), video);
    assert.equal(files.subtitles[0].lang, 'en');
    assert.deepEqual(fs.readFileSync(files.subtitles[0].path), subtitle);
    assert.equal(fs.existsSync(store.stagingDir('job-1')), false);
    // Survives a restart.
    assert.equal(new DownloadStore(root).get('job-1').state, 'ready');
  } finally {
    engine.stop();
    srv.close();
  }
});

test('a dropped connection resumes from the bytes received', async () => {
  const video = crypto.randomBytes(200_000);
  const subtitle = Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nHi\n');
  const { srv, origin, ranges } = await server({ video, subtitle, preparing: 0, dropFirstRange: true });
  const { store, engine } = setup(origin);
  engine.start();
  try {
    await until(() => store.get('job-1')?.state === 'ready');
    assert.deepEqual(fs.readFileSync(store.readyFiles('job-1').videoPath), video);
    assert.ok(ranges.some((range) => range.startsWith('1000-')), `resumed: ${ranges.join(', ')}`);
  } finally {
    engine.stop();
    srv.close();
  }
});

test('a damaged file fails the check and is never reused', async () => {
  const video = crypto.randomBytes(50_000);
  const subtitle = Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nHi\n');
  const { srv, origin } = await server({ video, subtitle, preparing: 0 });
  const { store, engine } = setup(origin);
  store.update('job-1', (record) => {
    record.assets = [{ urlPath: '/v1/downloads/jobs/job-1/video', diskName: 'video', sizeBytes: video.length, sha256: 'f'.repeat(64), lang: '', receivedBytes: 0, done: false }];
  });
  engine.start();
  try {
    await until(() => store.get('job-1')?.state === 'failed');
    assert.equal(store.get('job-1').reason, 'verification_failed');
    engine.resume('job-1');
    assert.equal(fs.existsSync(store.stagingDir('job-1')), false, 'staging cleared before a retry');
  } finally {
    engine.stop();
    srv.close();
  }
});

test('pause stops the transfer; remove deletes the files', async () => {
  const video = crypto.randomBytes(100_000);
  const subtitle = Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nHi\n');
  const { srv, origin } = await server({ video, subtitle, preparing: 0 });
  const { store, engine } = setup(origin);
  engine.pause('job-1');
  engine.start();
  try {
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(store.get('job-1').state, 'paused');
    engine.resume('job-1');
    await until(() => store.get('job-1')?.state === 'ready');
    const ready = store.readyDir('job-1');
    engine.remove('job-1');
    assert.equal(store.get('job-1'), null);
    assert.equal(fs.existsSync(ready), false);
  } finally {
    engine.stop();
    srv.close();
  }
});

test('manifests and part ranges', () => {
  assert.equal(manifestAssets({ manifestVersion: 2 }), null);
  assert.equal(manifestAssets({ manifestVersion: 1, video: { path: '/etc/passwd', sizeBytes: 1, sha256: 'a'.repeat(64) } }), null);
  assert.deepEqual(partRanges(10), [[0, 2], [3, 5], [6, 8], [9, 9]]);
  assert.deepEqual(partRanges(100 * 1024 * 1024).at(-1)[1], 100 * 1024 * 1024 - 1);
});

test('a large video arrives in four parts and is joined', async () => {
  const video = crypto.randomBytes(65 * 1024 * 1024);
  const subtitle = Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nHi\n');
  const { srv, origin, ranges } = await server({ video, subtitle, preparing: 0 });
  const { store, engine } = setup(origin);
  engine.start();
  try {
    await until(() => store.get('job-1')?.state === 'ready', 60_000);
    assert.equal(sha(fs.readFileSync(store.readyFiles('job-1').videoPath)), sha(video));
    assert.equal(ranges.filter((range) => !range.endsWith(`-${subtitle.length - 1}`)).length, 4);
  } finally {
    engine.stop();
    srv.close();
  }
});
