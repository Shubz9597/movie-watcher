// Electron adapter (M1.2): the ONLY module that reaches for
// window.electronAPI in the shared slice. Access is call-time and guarded —
// nothing here fabricates a global; missing bridges surface honest errors.
// Electron behavior is unchanged: this adapter wraps exactly the calls the
// pages already made (getCatalogState gating stays in App.tsx for now).
import type {
  ConnectionConfig,
  DesktopChrome,
  DeviceStorage,
  PlayerPort,
  PlayerRequest,
  Platform,
  ServerCompatibility,
} from './contracts.ts'
import { fetchServerVersion, rangesOverlap, CLIENT_SUPPORTED_PROTOCOL_RANGE } from '../lib/version-check.ts'
import { getDeviceId } from '../lib/device-id.ts'
import { offlineSkipSegments } from '../lib/offline-skip-segments.ts'
import { NativeDownloadsAdapter } from '../mobile/downloads-adapter.ts'
import { getVodBase } from '../lib/api-client.ts'
import { setBackendOrigin } from '../lib/connection-service.ts'
import { connectionFailureMessage, fetchWithTimeout } from '../lib/connection-diagnostics.ts'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function electronAPI(): any {
  return typeof window === 'undefined' ? null : window.electronAPI;
}

class ElectronStorage implements DeviceStorage {
  lastError: string | null = null;
  getClientId(): string {
    return getDeviceId();
  }
  getPreference(key: string): string | null {
    this.lastError = null;
    try {
      return window.localStorage.getItem(key);
    } catch (error) {
      this.lastError = String(error);
      return null;
    }
  }
  setPreference(key: string, value: string): void {
    this.lastError = null;
    try {
      window.localStorage.setItem(key, value);
    } catch (error) {
      this.lastError = String(error);
      console.warn('[Platform/Electron] Preference persistence failed:', error);
    }
  }
}

export function createElectronConnection(): ConnectionConfig {
  const listeners = new Set<(compat: ServerCompatibility) => void>();
  let current: ServerCompatibility = { status: 'checking', origin: getVodBase() };
  const emit = () => {
    for (const listener of Array.from(listeners)) listener(current);
  };
  return {
    async loadOrigin() {
      return getVodBase();
    },
    // Electron's origin is fixed by the build/config bridge (its own local
    // server). Save reports the unchanged origin so callers get honest state.
    async saveOrigin(origin: string) {
      return normalizeToCurrent(origin);
    },
    async check(): Promise<ServerCompatibility> {
      const origin = getVodBase();
      const version = await fetchServerVersion();
      current = compatibilityFromVersion(origin, version);
      emit();
      return current;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

function normalizeToCurrent(origin: string): string {
  // Only a same-origin value is accepted; anything else reports the live
  // origin so callers can reconcile instead of assuming success.
  void origin;
  return getVodBase();
}

// V1 watch endpoints key rows by subjectId. The existing shared pages obtain
// that subject from mw_device_id. Scope this aliasing to the Electron entry;
// preserve the desktop's own ID so disconnecting a phone profile restores it.
export function applyDesktopViewingProfile(api: { progressSubjectId?: string; desktopClientId?: string } | null): void {
  if (typeof window === 'undefined' || api?.progressSubjectId === undefined) return;
  const storage = window.localStorage;
  const requested = api.progressSubjectId;
  const originalKey = 'torwatch_desktop_original_device_id';
  const activeKey = 'torwatch_desktop_viewing_profile';
  if (requested) {
    if (!storage.getItem(originalKey)) {
      storage.setItem(originalKey, storage.getItem('mw_device_id') || api.desktopClientId || getDeviceId());
    }
    storage.setItem('mw_device_id', requested);
    storage.setItem(activeKey, requested);
  } else if (storage.getItem(activeKey)) {
    const original = storage.getItem(originalKey) || api.desktopClientId;
    if (original) storage.setItem('mw_device_id', original);
    storage.removeItem(activeKey);
    storage.removeItem(originalKey);
  }
}

export function compatibilityFromVersion(
  origin: string,
  version: { serverVersion?: string; supportedProtocolRange?: number[] } | null,
): ServerCompatibility {
  if (!version) {
    return { status: 'unreachable', origin, message: 'The TorWatch server could not be reached. Check your connection and the server address.' };
  }
  if (version.supportedProtocolRange && !rangesOverlap(version.supportedProtocolRange, CLIENT_SUPPORTED_PROTOCOL_RANGE)) {
    return {
      status: 'incompatible',
      origin,
      message: `The server protocol range [${version.supportedProtocolRange[0]},${version.supportedProtocolRange[1]}] does not overlap this client's [${CLIENT_SUPPORTED_PROTOCOL_RANGE[0]},${CLIENT_SUPPORTED_PROTOCOL_RANGE[1]}]. Upgrade TorWatch (client or server).`,
      serverVersion: version.serverVersion,
      supportedProtocolRange: version.supportedProtocolRange,
    };
  }
  return {
    status: 'ready',
    origin,
    serverVersion: version.serverVersion,
    supportedProtocolRange: version.supportedProtocolRange,
  };
}

export function createElectronPlatform(): Platform {
  const api = electronAPI();
  // Desktop-only bootstrap: set the saved address before any stores mount.
  // A server change relaunches Electron, recreating MPV and renderer together.
  if (api?.backendOrigin) setBackendOrigin(api.backendOrigin);
  applyDesktopViewingProfile(api);
  const desktop: DesktopChrome | undefined = api
    ? {
        openSetup: () => api.openSetup?.(),
        openTmdbGuide: () => api.openTmdbGuide?.(),
        repairTmdb: (credential: unknown) => api.repairTmdb?.(credential),
        debugLog: (message: string, meta?: Record<string, unknown>) => api.debugLog?.(message, meta),
      }
    : undefined;

  // Player port (M2.3): wraps the exact MPV bridge calls the pages made
  // directly, so desktop playback behavior is preserved byte-for-byte.
  const player: PlayerPort | undefined = api
    ? {
        async start(request: PlayerRequest): Promise<void> {
          if (!api) throw new Error('The Electron playback bridge is unavailable. Restart TorWatch and try again.');
          const result = await api.playInMpv({ ...request, clientId: api.desktopClientId || getDeviceId() });
          if (!result?.ok) {
            throw new Error(result?.error || 'The selected source could not be played.');
          }
        },
        // A download on this PC (electron/downloads): the same player.
        async startLocal(input: { downloadId: string; title: string; posterUrl?: string | null }): Promise<void> {
          if (!api?.playLocal) throw new Error('Downloads can’t be played in this version. Update TorWatch.');
          const result = await api.playLocal({
            ...input,
            subjectId: api.progressSubjectId,
            clientId: api.desktopClientId || getDeviceId(),
            skipSegments: offlineSkipSegments(input.downloadId).map(({ type, start, end }) => ({ type, start, end })),
          });
          if (!result?.ok) throw new Error(result?.error || 'This download could not be played.');
        },
        async stop(): Promise<void> {
          if (!api?.stopMpv) return;
          return api.stopMpv();
        },
        onStopped(callback: (event: { reason?: 'stopped' | 'ended' }) => void): () => void {
          return api.onMpvStopped?.(callback) ?? (() => undefined);
        },
      }
    : undefined;

  return {
    kind: 'electron',
    connection: createElectronConnection(),
    storage: new ElectronStorage(),
    desktop,
    player,
    // Windows keeps downloads too (the phone's Downloads).
    ...(api?.downloads ? { downloads: new NativeDownloadsAdapter() } : {}),
  };
}

// Health/version discovery helper shared by entries: a bare HEAD-class check
// against the backend without gating (FR-011).
export async function probeBackendOrigin(origin: string): Promise<ServerCompatibility> {
  const doFetch = fetch.bind(globalThis);
  try {
    const response = await fetchWithTimeout(
      doFetch,
      `${origin.replace(/\/+$/, '')}/v1/version`,
      { headers: { Accept: 'application/json' } },
    );
    console.debug('[Platform] version probe', origin, response.status);
    if (response.ok) {
      return compatibilityFromVersion(origin, await response.json());
    }
    return { status: 'unreachable', origin, message: `The server responded with status ${response.status}.` };
  } catch (error) {
    return { status: 'unreachable', origin, message: connectionFailureMessage(error, origin) };
  }
}
