// The app's version and build number, stamped into every web bundle
// (desktop, phone, browser) at build time.
//
// CI sets TORWATCH_VERSION (e.g. 2.0.15) and TORWATCH_BUILD (15) for every
// platform from one run, so the iPhone, Android and Windows apps of one push
// share a number. Local builds fall back to package.json's version and build
// 0, which never asks for updates.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export function resolveBuildInfo(env = process.env) {
  const pkg = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8'));
  const build = Number.parseInt(env.TORWATCH_BUILD ?? '', 10);
  return {
    version: (env.TORWATCH_VERSION || pkg.version || '0.0.0').trim(),
    build: Number.isFinite(build) && build > 0 ? build : 0,
  };
}

export function buildInfoDefine(env = process.env) {
  const { version, build } = resolveBuildInfo(env);
  return {
    __TORWATCH_VERSION__: JSON.stringify(version),
    __TORWATCH_BUILD__: JSON.stringify(build),
  };
}
