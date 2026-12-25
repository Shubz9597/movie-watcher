// Assembles one TorWatch release (CI "Apps" workflow, publish job).
//
//   node release-assets.mjs prepare <dist> <previous> <out>
//     <dist>/windows: "TorWatch Setup V.exe", its .blockmap, latest.yml, the
//                     "TorWatch Windows V.zip" bundle
//     <dist>/android: app-release.apk
//                     (no folder for a platform that failed or is unsigned)
//     <previous>:     the last release's apps.json and latest.yml, if any
//     <out>:          the release's files, renamed for GitHub, plus apps.json
//   node release-assets.mjs ios <apps.json> <apple app id>
//     marks this build's iPhone app as installable from TestFlight.
//
// env: VERSION (2.0.15), BUILD (15), REPO (owner/name).
// A platform that failed to build keeps the previous release's entry, so its
// apps keep pointing at the newest build that exists. latest.yml (the Windows
// updater's feed) uses absolute download links for the same reason. A platform
// that did build but whose files are not where they belong stops the release.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const { VERSION, BUILD, REPO } = process.env;
const build = Number(BUILD);
if (!/^\d+\.\d+\.\d+$/.test(VERSION || '') || !Number.isInteger(build) || build <= 0) throw new Error('VERSION/BUILD are not set');

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};
const find = (dir, test) => {
  try {
    return fs.readdirSync(dir).filter(test).map((name) => path.join(dir, name))[0] || null;
  } catch {
    return null;
  }
};

const [mode, ...args] = process.argv.slice(2);

if (mode === 'prepare') {
  if (!REPO) throw new Error('REPO is not set');
  const [dist, previousDir, out] = args;
  fs.mkdirSync(out, { recursive: true });
  const download = (name) => `https://github.com/${REPO}/releases/download/v${VERSION}/${name}`;
  const previous = readJson(path.join(previousDir, 'apps.json')) || {};
  const manifest = {
    version: VERSION,
    build,
    publishedAt: new Date().toISOString(),
    commit: process.env.GITHUB_SHA || undefined,
    ios: previous.ios,
    android: previous.android,
    windows: previous.windows,
  };

  const stray = fs.existsSync(dist) ? fs.readdirSync(dist).filter((name) => name !== 'windows' && name !== 'android') : [];
  if (stray.length) throw new Error(`unexpected files in ${dist}: ${stray.join(', ')}`);

  // Windows
  const windows = path.join(dist, 'windows');
  const installer = find(windows, (name) => name.endsWith('.exe'));
  const latest = find(windows, (name) => name === 'latest.yml');
  if (installer && latest) {
    const name = `TorWatch-Setup-${VERSION}.exe`;
    fs.copyFileSync(installer, path.join(out, name));
    const blockmap = find(windows, (file) => file.endsWith('.exe.blockmap'));
    if (blockmap) fs.copyFileSync(blockmap, path.join(out, `${name}.blockmap`));
    // url:/path: point at this release's installer, whatever builder named it.
    const yml = fs.readFileSync(latest, 'utf8').replace(/^(\s*(?:-\s*)?(?:url|path):\s*).+$/gm, `$1${download(name)}`);
    if (!yml.includes(`version: ${VERSION}`)) throw new Error(`latest.yml is not for ${VERSION}`);
    fs.writeFileSync(path.join(out, 'latest.yml'), yml);
    manifest.windows = { version: VERSION, build };
  } else if (fs.existsSync(windows)) {
    throw new Error(`no installer or latest.yml in ${windows}`);
  } else if (fs.existsSync(path.join(previousDir, 'latest.yml'))) {
    fs.copyFileSync(path.join(previousDir, 'latest.yml'), path.join(out, 'latest.yml'));
  }
  const bundle = find(windows, (name) => name.endsWith('.zip'));
  if (bundle) fs.copyFileSync(bundle, path.join(out, `TorWatch-Windows-${VERSION}.zip`));

  // Android
  const apk = find(path.join(dist, 'android'), (name) => name.endsWith('.apk'));
  if (apk) {
    const name = `TorWatch-${VERSION}.apk`;
    const bytes = fs.readFileSync(apk);
    fs.writeFileSync(path.join(out, name), bytes);
    manifest.android = {
      version: VERSION,
      build,
      apk: download(name),
      sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
      size: bytes.length,
    };
  } else if (fs.existsSync(path.join(dist, 'android'))) {
    throw new Error(`no APK in ${path.join(dist, 'android')}`);
  }

  fs.writeFileSync(path.join(out, 'apps.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(JSON.stringify(manifest, null, 2));
} else if (mode === 'ios') {
  const [file, appId] = args;
  const manifest = readJson(file);
  if (!manifest) throw new Error(`${file} is not readable`);
  manifest.ios = {
    version: VERSION,
    build,
    testflight: /^\d+$/.test(appId || '') ? `itms-beta://beta.itunes.apple.com/v1/app/${appId}` : 'itms-beta://',
  };
  fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(JSON.stringify(manifest.ios));
} else {
  throw new Error('usage: release-assets.mjs prepare <dist> <previous> <out> | ios <apps.json> <app id>');
}
