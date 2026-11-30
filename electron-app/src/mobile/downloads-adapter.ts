// Native downloads adapter (offline-downloads D03/D05). The C-stage stub
// reported unavailable; this version speaks to TorWatchDownloadsPlugin when
// the native bridge exists.
//
// D05 production gate: the Downloads destination is exposed only when the
// native bridge exists. Source actions enqueue through download-queue.ts.
import { registerPlugin } from '@capacitor/core';
import type { DownloadsInventory, DownloadsPort, DownloadsStorage } from '../platform/contracts.ts';
import type { TorWatchDownloadsPluginInterface } from '../platform/native-downloads.ts';

export const DOWNLOADS_UI_ENABLED = true;

let plugin: TorWatchDownloadsPluginInterface | null = null;

// Same explicit detection as native-player.ts — never guessed from user
// agents. The implementation check avoids offering downloads in an older
// native shell that does not contain the plugin yet.
function isNativeDownloadsAvailable(): boolean {
  const capacitor = (window as unknown as {
    Capacitor?: {
      isNativePlatform?: () => boolean;
      isPluginAvailable?: (name: string) => boolean;
    };
  }).Capacitor;
  return typeof capacitor?.isNativePlatform === 'function'
    && capacitor.isNativePlatform() === true
    && typeof capacitor.isPluginAvailable === 'function'
    && capacitor.isPluginAvailable('TorWatchDownloads') === true;
}

function getPlugin(): TorWatchDownloadsPluginInterface | null {
  // Windows: the same methods over IPC (electron/downloads).
  const desktop = typeof window !== 'undefined' ? window.electronAPI?.downloads : undefined;
  if (desktop) return desktop as unknown as TorWatchDownloadsPluginInterface;
  if (!isNativeDownloadsAvailable()) return null;
  if (!plugin) {
    plugin = registerPlugin<TorWatchDownloadsPluginInterface>('TorWatchDownloads');
  }
  return plugin;
}

function repairMessage(reason: string): string {
  switch (reason) {
    case 'network_failed':
      return 'Connection interrupted';
    case 'server_error':
      return 'Server unavailable';
    case 'verification_failed':
      return 'File check failed';
    case 'storage_failed':
      return 'Couldn’t save the finished file';
    case 'server_failed':
      return 'The server couldn’t prepare it';
    default:
      return 'Download interrupted';
  }
}

export class NativeDownloadsAdapter implements DownloadsPort {
  async inventory(): Promise<DownloadsInventory> {
    const native = getPlugin();
    if (!native) {
      return { available: false, unreadable: false, items: [] };
    }
    try {
      const { items } = await native.list();
      return {
        available: DOWNLOADS_UI_ENABLED,
        unreadable: false,
        items: items.map((item) => ({
          downloadId: item.downloadId,
          title: item.title,
          posterUrl: item.posterUrl || undefined,
          subtitle: Array.from(new Set([item.subtitleLabel, item.season > 0 ? `S${item.season} E${item.episode}` : item.episode > 1000 ? `Extra · ${item.episode - 1000}` : null]))
            .filter(Boolean)
            .join(' · '),
          seriesId: item.seriesId,
          positionS: item.positionS,
          durationS: item.durationS,
          season: item.season,
          episode: item.episode,
          state: item.state === 'ready' ? 'ready' : 'needs-repair',
          transferState: item.state,
          sizeBytes: item.totalBytes > 0 ? item.totalBytes : undefined,
          receivedBytes: item.receivedBytes > 0 ? item.receivedBytes : 0,
          bytesPerSecond: item.bytesPerSecond,
          etaSeconds: item.etaSeconds,
          repairReason: item.state === 'failed' ? repairMessage(item.reason) : undefined,
          waitingForServer: item.state === 'queued' || item.state === 'downloading' || item.state === 'paused',
          awaitingServer: item.awaitingServer === true,
          waitingForWifi: item.waitingForWifi === true,
        })),
      };
    } catch (error) {
      // A failed inventory read is a storage error — never "zero downloads"
      // (spec C2). The Downloads surface renders its repair/retry state.
      console.error('[Downloads/Native] inventory read failed:', error);
      return { available: DOWNLOADS_UI_ENABLED, unreadable: true, items: [] };
    }
  }

  async remove(downloadId: string): Promise<void> {
    const native = getPlugin();
    if (!native) throw new Error('Downloads are unavailable on this device.');
    await native.remove({ downloadId });
  }

  async storage(): Promise<DownloadsStorage> {
    const native = getPlugin();
    if (!native) throw new Error('Downloads are unavailable on this device.');
    return native.storage();
  }
}

/** Access to the raw native bridge. Null outside native Capacitor. */
export function getNativeDownloads(): TorWatchDownloadsPluginInterface | null {
  return getPlugin();
}
