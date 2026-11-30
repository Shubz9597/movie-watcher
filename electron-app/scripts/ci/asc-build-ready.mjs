// Waits until App Store Connect has processed an uploaded build, so the apps
// only announce an iPhone update TestFlight can install.
//
// env: ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_P8 (the .p8 text), BUNDLE_ID,
//      VERSION (2.0.15), BUILD (15), TIMEOUT_MINUTES (default 45)
// Writes app_id=<Apple app id> to $GITHUB_OUTPUT; exits 1 if the build fails
// processing or does not finish in time.
import crypto from 'node:crypto';
import fs from 'node:fs';

const env = process.env;
for (const name of ['ASC_KEY_ID', 'ASC_ISSUER_ID', 'ASC_KEY_P8', 'BUNDLE_ID', 'VERSION', 'BUILD']) {
  if (!env[name]) throw new Error(`${name} is not set`);
}

const base64url = (data) => Buffer.from(data).toString('base64url');

function token() {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: 'ES256', kid: env.ASC_KEY_ID, typ: 'JWT' }));
  const payload = base64url(JSON.stringify({ iss: env.ASC_ISSUER_ID, iat: now, exp: now + 15 * 60, aud: 'appstoreconnect-v1' }));
  const signature = crypto.sign('sha256', Buffer.from(`${header}.${payload}`), {
    key: env.ASC_KEY_P8,
    dsaEncoding: 'ieee-p1363',
  });
  return `${header}.${payload}.${base64url(signature)}`;
}

async function api(path) {
  const response = await fetch(`https://api.appstoreconnect.apple.com${path}`, {
    headers: { Authorization: `Bearer ${token()}` },
  });
  if (!response.ok) throw new Error(`App Store Connect ${path.split('?')[0]}: HTTP ${response.status}`);
  return response.json();
}

const apps = await api(`/v1/apps?filter[bundleId]=${encodeURIComponent(env.BUNDLE_ID)}&fields[apps]=bundleId`);
const app = apps.data?.find((entry) => entry.attributes?.bundleId === env.BUNDLE_ID);
if (!app) throw new Error(`No App Store Connect app for ${env.BUNDLE_ID}`);
if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `app_id=${app.id}\n`);

const deadline = Date.now() + Number(env.TIMEOUT_MINUTES || 45) * 60_000;
const query = `/v1/builds?filter[app]=${app.id}&filter[version]=${encodeURIComponent(env.BUILD)}`
  + `&filter[preReleaseVersion.version]=${encodeURIComponent(env.VERSION)}&fields[builds]=processingState,version`;
let last = '';
for (;;) {
  let state = 'NOT_FOUND';
  try {
    const builds = await api(query);
    state = builds.data?.[0]?.attributes?.processingState || 'NOT_FOUND';
  } catch (error) {
    state = `ERROR (${error.message})`;
  }
  if (state !== last) console.log(`${new Date().toISOString()} build ${env.VERSION} (${env.BUILD}): ${state}`);
  last = state;
  if (state === 'VALID') break;
  if (state === 'FAILED' || state === 'INVALID') {
    console.log(`::error::Apple could not process build ${env.BUILD}: ${state}`);
    process.exit(1);
  }
  if (Date.now() > deadline) {
    console.log(`::warning::Build ${env.BUILD} still not processed (${state}); the apps will hear about it with the next release.`);
    process.exit(1);
  }
  await new Promise((resolve) => setTimeout(resolve, 30_000));
}
