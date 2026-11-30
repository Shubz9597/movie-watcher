import assert from 'node:assert/strict';
import test from 'node:test';

import { NativeUpdateDriver, offerFor, parseManifest } from '../../src/lib/app-updates.ts';

const sha = 'a'.repeat(64);
const manifest = {
  ios: { version: '2.0.15', build: 15, testflight: 'itms-beta://beta.itunes.apple.com/v1/app/123' },
  android: { version: '2.0.15', build: 15, apk: 'https://github.com/o/r/releases/download/v2.0.15/TorWatch-2.0.15.apk', sha256: sha },
  windows: { version: '2.0.15', build: 15 },
};

test('offers only a newer build of this platform', () => {
  assert.deepEqual(offerFor(manifest, 'ios', 12), { platform: 'ios', version: '2.0.15', build: 15, url: manifest.ios.testflight });
  assert.equal(offerFor(manifest, 'ios', 15), null, 'same build');
  assert.equal(offerFor(manifest, 'ios', 16), null, 'older build');
  assert.equal(offerFor(manifest, 'android', 0), null, 'local builds never update');
  assert.equal(offerFor({}, 'android', 3), null);
  assert.equal(offerFor(null, 'windows', 3), null);
  assert.equal(offerFor('nonsense', 'windows', 3), null);
});

test('an Android offer needs an https APK and its SHA-256', () => {
  assert.equal(offerFor(manifest, 'android', 12)?.sha256, sha);
  assert.equal(offerFor({ android: { ...manifest.android, apk: 'http://x/a.apk' } }, 'android', 1), null);
  assert.equal(offerFor({ android: { ...manifest.android, sha256: 'xyz' } }, 'android', 1), null);
  assert.equal(offerFor({ ios: { ...manifest.ios, testflight: 'javascript:alert(1)' } }, 'ios', 1)?.url, 'itms-beta://');
});

test('parses a manifest that arrives as text', () => {
  assert.deepEqual(parseManifest(JSON.stringify(manifest)), manifest);
  assert.equal(parseManifest('<html>'), null);
});

function driver(platform, overrides = {}) {
  let clock = 0;
  const calls = [];
  const deps = {
    fetchManifest: async () => manifest,
    openURL: async (url) => { calls.push(['open', url]); },
    install: async (offer, onProgress) => { onProgress(50); calls.push(['install', offer.build]); },
    now: () => clock,
    ...overrides,
  };
  const instance = new NativeUpdateDriver(platform, 12, deps);
  return { instance, calls, tick: (ms) => { clock += ms; } };
}

test('iPhone: Update opens TestFlight', async () => {
  const { instance, calls } = driver('ios');
  await instance.check(true);
  assert.equal(instance.state().phase, 'available');
  await instance.apply();
  assert.deepEqual(calls, [['open', manifest.ios.testflight]]);
});

test('iPhone: falls back to TestFlight on the App Store', async () => {
  const opened = [];
  const { instance } = driver('ios', {
    openURL: async (url) => {
      opened.push(url);
      if (url.startsWith('itms-beta')) throw new Error('no TestFlight');
    },
  });
  await instance.check(true);
  await instance.apply();
  assert.equal(opened[1], 'https://apps.apple.com/app/testflight/id899247664');
});

test('Android: downloads with progress, then shows the installer; failures can be retried', async () => {
  const phases = [];
  let fail = true;
  const { instance, calls } = driver('android', {
    install: async (offer, onProgress) => {
      onProgress(40);
      if (fail) throw new Error('The download was damaged. Try again.');
      calls.push(['install', offer.build]);
    },
  });
  instance.subscribe((state) => phases.push(state.phase === 'downloading' ? `downloading:${state.percent}` : state.phase));
  await instance.check(true);
  await instance.apply();
  assert.equal(instance.state().phase, 'failed');
  assert.equal(instance.state().message, 'The download was damaged. Try again.');
  fail = false;
  await instance.apply();
  assert.equal(instance.state().phase, 'installing');
  assert.deepEqual(phases, ['available', 'downloading:null', 'downloading:40', 'failed', 'downloading:null', 'downloading:40', 'installing']);
  assert.deepEqual(calls, [['install', 15]]);
});

test('checks are throttled unless forced, and a failed check keeps the offer', async () => {
  let fetches = 0;
  let offline = false;
  const { instance, tick } = driver('ios', {
    fetchManifest: async () => {
      fetches += 1;
      if (offline) throw new Error('offline');
      return manifest;
    },
  });
  await instance.check();
  await instance.check();
  assert.equal(fetches, 1);
  tick(31 * 60_000);
  offline = true;
  await instance.check();
  assert.equal(fetches, 2);
  assert.equal(instance.state().phase, 'available');
  await instance.check(true);
  assert.equal(fetches, 3);
});
