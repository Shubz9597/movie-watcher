// App updates for every platform (TorWatch 2).
//
// Every push to main builds the iPhone, Android and Windows apps with one
// shared build number (CI "Apps" workflow) and publishes a GitHub release
// whose apps.json lists the newest build of each:
//
//   { "ios":     { "version": "2.0.15", "build": 15, "testflight": "itms-beta://…" },
//     "android": { "version": "2.0.15", "build": 15, "apk": "https://…", "sha256": "…" },
//     "windows": { "version": "2.0.15", "build": 15 } }
//
// Each app installs from its own source:
//   - Windows: electron-updater downloads in the background (main process);
//     the banner offers Restart, and quitting installs it anyway.
//   - Android: the app downloads the APK, checks its SHA-256 and hands it to
//     Android's installer (one tap).
//   - iPhone: TestFlight installs it (Automatic Updates); the banner opens
//     TestFlight on TorWatch, since iOS never lets an app install itself.
// The browser always loads the newest web app from the server: no updates.
import { APP_BUILD, APP_VERSION } from './app-build.ts';

export const UPDATE_MANIFEST_URL = 'https://github.com/Shubz9597/movie-watcher/releases/latest/download/apps.json';
// TestFlight on the App Store, when TestFlight itself is missing.
export const TESTFLIGHT_STORE_URL = 'https://apps.apple.com/app/testflight/id899247664';

export type UpdatePlatform = 'ios' | 'android' | 'windows';

export type UpdateOffer = {
  platform: UpdatePlatform;
  version: string;
  build: number;
  /** iPhone: TestFlight link. Android: the APK. */
  url?: string;
  sha256?: string;
};

export type UpdateState =
  | { phase: 'none' }
  | { phase: 'available'; offer: UpdateOffer }
  | { phase: 'downloading'; offer: UpdateOffer; percent: number | null }
  /** Windows: downloaded; restarting installs it. */
  | { phase: 'ready'; offer: UpdateOffer }
  /** Android: the system installer is showing. */
  | { phase: 'installing'; offer: UpdateOffer }
  | { phase: 'failed'; offer: UpdateOffer; message: string };

export const NO_UPDATE: UpdateState = { phase: 'none' };

export const current = { version: APP_VERSION, build: APP_BUILD };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The update this build should offer, or null. Build 0 (a local build)
 *  never offers one, and a manifest entry that is not newer is ignored. */
export function offerFor(manifest: unknown, platform: UpdatePlatform, currentBuild: number): UpdateOffer | null {
  if (!Number.isInteger(currentBuild) || currentBuild <= 0 || !isRecord(manifest)) return null;
  const entry = manifest[platform];
  if (!isRecord(entry)) return null;
  const { version, build } = entry;
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) return null;
  if (typeof build !== 'number' || !Number.isInteger(build) || build <= currentBuild) return null;
  if (platform === 'android') {
    const { apk, sha256 } = entry;
    if (typeof apk !== 'string' || !apk.startsWith('https://')) return null;
    if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) return null;
    return { platform, version, build, url: apk, sha256 };
  }
  if (platform === 'ios') {
    const link = entry.testflight;
    const url = typeof link === 'string' && /^(itms-beta|https):\/\//.test(link) ? link : 'itms-beta://';
    return { platform, version, build, url };
  }
  return { platform, version, build };
}

export function parseManifest(body: unknown): unknown {
  if (typeof body !== 'string') return body;
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------

export interface UpdateDriver {
  readonly platform: UpdatePlatform;
  state(): UpdateState;
  subscribe(listener: (state: UpdateState) => void): () => void;
  /** Looks for a newer build. `force` skips the throttle. */
  check(force?: boolean): Promise<void>;
  /** Installs (Android), restarts into it (Windows) or opens TestFlight. */
  apply(): Promise<void>;
}

class Listeners {
  private listeners = new Set<(state: UpdateState) => void>();
  add(listener: (state: UpdateState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emit(state: UpdateState): void {
    for (const listener of this.listeners) listener(state);
  }
}

export type NativeUpdateDeps = {
  fetchManifest(): Promise<unknown>;
  openURL(url: string): Promise<void>;
  /** Android: download, verify and open the installer. */
  install(offer: UpdateOffer, onProgress: (percent: number | null) => void): Promise<void>;
  now(): number;
};

const CHECK_EVERY_MS = 30 * 60_000;

/** iPhone and Android: the app asks the release manifest itself. */
export class NativeUpdateDriver implements UpdateDriver {
  private current: UpdateState = NO_UPDATE;
  private readonly listeners = new Listeners();
  private lastCheck = Number.NEGATIVE_INFINITY;
  private checking: Promise<void> | null = null;

  readonly platform: 'ios' | 'android';
  private readonly build: number;
  private readonly deps: NativeUpdateDeps;

  constructor(platform: 'ios' | 'android', build: number, deps: NativeUpdateDeps) {
    this.platform = platform;
    this.build = build;
    this.deps = deps;
  }

  state(): UpdateState {
    return this.current;
  }

  subscribe(listener: (state: UpdateState) => void): () => void {
    return this.listeners.add(listener);
  }

  private set(state: UpdateState): void {
    this.current = state;
    this.listeners.emit(state);
  }

  check(force = false): Promise<void> {
    if (this.checking) return this.checking;
    if (!force && this.deps.now() - this.lastCheck < CHECK_EVERY_MS) return Promise.resolve();
    this.lastCheck = this.deps.now();
    this.checking = (async () => {
      try {
        const offer = offerFor(await this.deps.fetchManifest(), this.platform, this.build);
        const busy = this.current.phase === 'downloading' || this.current.phase === 'installing';
        if (!offer) {
          if (!busy) this.set(NO_UPDATE);
        } else if (!busy || ('offer' in this.current && this.current.offer.build !== offer.build)) {
          this.set({ phase: 'available', offer });
        }
      } catch {
        // Offline or GitHub unreachable: keep what we knew; ask again later.
      } finally {
        this.checking = null;
      }
    })();
    return this.checking;
  }

  async apply(): Promise<void> {
    const state = this.current;
    if (!('offer' in state) || state.phase === 'downloading') return;
    const { offer } = state;
    if (this.platform === 'ios') {
      try {
        await this.deps.openURL(offer.url || 'itms-beta://');
      } catch {
        await this.deps.openURL(TESTFLIGHT_STORE_URL).catch(() => {});
      }
      return;
    }
    this.set({ phase: 'downloading', offer, percent: null });
    try {
      await this.deps.install(offer, (percent) => {
        if (this.current.phase === 'downloading') this.set({ phase: 'downloading', offer, percent });
      });
      this.set({ phase: 'installing', offer });
    } catch (error) {
      const message = error instanceof Error && error.message ? error.message : 'The update could not be downloaded.';
      this.set({ phase: 'failed', offer, message });
    }
  }
}

// Windows: the main process owns electron-updater; the renderer mirrors it.
export type DesktopUpdatesBridge = {
  getState(): Promise<UpdateState>;
  onState(callback: (state: UpdateState) => void): () => void;
  check(): Promise<void>;
  restart(): Promise<void>;
};

export class DesktopUpdateDriver implements UpdateDriver {
  readonly platform = 'windows' as const;
  private current: UpdateState = NO_UPDATE;
  private readonly listeners = new Listeners();

  private readonly bridge: DesktopUpdatesBridge;

  constructor(bridge: DesktopUpdatesBridge) {
    this.bridge = bridge;
    bridge.onState((state) => this.set(state));
    void bridge.getState().then((state) => this.set(state)).catch(() => {});
  }

  private set(state: UpdateState): void {
    this.current = state;
    this.listeners.emit(state);
  }

  state(): UpdateState {
    return this.current;
  }

  subscribe(listener: (state: UpdateState) => void): () => void {
    return this.listeners.add(listener);
  }

  check(): Promise<void> {
    return this.bridge.check().catch(() => {});
  }

  async apply(): Promise<void> {
    if (this.current.phase === 'ready') await this.bridge.restart();
    else if (this.current.phase === 'failed') await this.bridge.check();
  }
}

type CapacitorGlobal = { isNativePlatform?: () => boolean; getPlatform?: () => string };

type UpdatesPlugin = {
  openURL(options: { url: string }): Promise<void>;
  install(options: { url: string; sha256: string }): Promise<void>;
  addListener(event: 'progress', callback: (event: { percent?: number }) => void): Promise<{ remove(): Promise<void> }>;
};

async function nativeDeps(): Promise<NativeUpdateDeps> {
  const { CapacitorHttp, registerPlugin } = await import('@capacitor/core');
  const plugin = registerPlugin<UpdatesPlugin>('TorWatchUpdates');
  return {
    async fetchManifest() {
      // Native HTTP: follows GitHub's redirect and needs no CORS.
      const response = await CapacitorHttp.get({
        url: `${UPDATE_MANIFEST_URL}?t=${Date.now()}`,
        headers: { 'Cache-Control': 'no-cache' },
        responseType: 'json',
        connectTimeout: 15_000,
        readTimeout: 15_000,
      });
      if (response.status !== 200) throw new Error(`Update check failed (${response.status})`);
      return parseManifest(response.data);
    },
    openURL: (url) => plugin.openURL({ url }),
    async install(offer, onProgress) {
      if (!offer.url || !offer.sha256) throw new Error('This update has no download.');
      const handle = await plugin.addListener('progress', (event) => {
        onProgress(typeof event.percent === 'number' ? event.percent : null);
      });
      try {
        await plugin.install({ url: offer.url, sha256: offer.sha256 });
      } finally {
        void handle.remove();
      }
    },
    now: () => Date.now(),
  };
}

let driver: Promise<UpdateDriver | null> | null = null;

/** This app's update driver, or null (browser, local builds). */
export function getUpdateDriver(): Promise<UpdateDriver | null> {
  if (driver) return driver;
  driver = (async () => {
    if (typeof window === 'undefined') return null;
    const bridge = (window as unknown as { electronAPI?: { updates?: DesktopUpdatesBridge } }).electronAPI?.updates;
    if (bridge) return new DesktopUpdateDriver(bridge);
    if (APP_BUILD <= 0) return null;
    const capacitor = (window as unknown as { Capacitor?: CapacitorGlobal }).Capacitor;
    if (capacitor?.isNativePlatform?.() !== true) return null;
    const platform = capacitor.getPlatform?.();
    if (platform !== 'ios' && platform !== 'android') return null;
    return new NativeUpdateDriver(platform, APP_BUILD, await nativeDeps());
  })().catch(() => null);
  return driver;
}

const DISMISSED_KEY = 'torwatch_update_dismissed_build';

export function dismissedBuild(): number {
  try {
    return Number.parseInt(window.localStorage.getItem(DISMISSED_KEY) || '0', 10) || 0;
  } catch {
    return 0;
  }
}

export function dismissBuild(build: number): void {
  try {
    window.localStorage.setItem(DISMISSED_KEY, String(build));
  } catch {
    // Storage blocked: the banner just comes back next launch.
  }
}
