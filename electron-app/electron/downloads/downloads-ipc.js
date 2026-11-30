// Desktop downloads over IPC: the phone's TorWatchDownloads methods with the
// same arguments and answers (src/platform/native-downloads.ts), so the
// shared download queue, Downloads screen and player work unchanged. Files
// go to <Videos>/TorWatch Downloads.
import fs from "node:fs";
import path from "node:path";
import { BrowserWindow, shell } from "electron";
import { DownloadEngine } from "./download-engine.js";
import { DownloadStore, diskName, receivedBytes, totalBytes } from "./download-store.js";

const ASSET_PATH = /^\/v1\/downloads\/jobs\//;

function assetsFrom(request) {
  if (!request?.video) return [];
  const video = request.video;
  const valid = (asset) => typeof asset?.path === "string" && ASSET_PATH.test(asset.path)
    && Number(asset.sizeBytes) > 0 && /^[0-9a-fA-F]{64}$/.test(String(asset.sha256 || ""));
  if (!valid(video)) throw new Error("The download request is incomplete.");
  const assets = [{ urlPath: video.path, diskName: diskName(""), sizeBytes: Number(video.sizeBytes), sha256: video.sha256.toLowerCase(), lang: "", receivedBytes: 0, done: false }];
  for (const sub of Array.isArray(request.subtitles) ? request.subtitles : []) {
    const lang = String(sub?.lang || "").toLowerCase();
    if (!/^[a-z]{2}$/.test(lang) || !valid(sub)) throw new Error("A requested subtitle sidecar is malformed.");
    assets.push({ urlPath: sub.path, diskName: diskName(lang), sizeBytes: Number(sub.sizeBytes), sha256: sub.sha256.toLowerCase(), lang, receivedBytes: 0, done: false });
  }
  return assets;
}

function folderSize(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) total += folderSize(file);
    else if (entry.isFile()) total += fs.statSync(file).size;
  }
  return total;
}

export function registerDownloadsIpc(ipcMain, { root, log = () => {}, stopLocalPlayback = async () => {} }) {
  const store = new DownloadStore(root);
  let changeQueued = false;
  const broadcast = () => {
    // Progress changes often: the screens re-read at most every 300 ms.
    if (changeQueued) return;
    changeQueued = true;
    setTimeout(() => {
      changeQueued = false;
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) window.webContents.send("downloads:changed", {});
      }
    }, 300);
  };
  const engine = new DownloadEngine(store, { onChange: broadcast, log });

  const id = (options) => {
    const value = String(options?.downloadId || "");
    if (!value) throw new Error("The download identifier is missing.");
    return value;
  };

  ipcMain.handle("downloads:isAvailable", () => ({ available: true }));

  ipcMain.handle("downloads:list", () => ({
    items: store.list().map((record) => {
      const progress = store.loadProgress(record.downloadId);
      return {
        downloadId: record.downloadId,
        instanceId: record.instanceId,
        origin: record.origin,
        seriesId: record.seriesId,
        season: record.season,
        episode: record.episode,
        title: record.title,
        posterUrl: record.posterUrl,
        subtitleLabel: record.subtitleLabel,
        state: record.state,
        reason: record.reason,
        receivedBytes: receivedBytes(record),
        totalBytes: totalBytes(record),
        ...engine.metrics(record.downloadId),
        awaitingServer: record.assets.length === 0,
        waitingForWifi: false,
        ...(progress ? {
          positionS: progress.positionS,
          durationS: progress.durationS,
          progressUpdatedAt: progress.updatedAt,
          subtitleLang: progress.subtitleLang,
        } : {}),
      };
    }),
  }));

  ipcMain.handle("downloads:enqueue", (_event, request) => {
    const required = ["downloadId", "instanceId", "clientId", "seriesId", "title"];
    if (required.some((key) => !String(request?.[key] || "")) || !/^https?:\/\//.test(String(request?.origin || ""))) {
      throw new Error("The download request is incomplete.");
    }
    engine.enqueue({
      downloadId: String(request.downloadId),
      instanceId: String(request.instanceId),
      origin: String(request.origin),
      clientId: String(request.clientId),
      seriesId: String(request.seriesId),
      season: Number(request.season) || 0,
      episode: Number(request.episode) || 0,
      title: String(request.title),
      posterUrl: String(request.posterUrl || ""),
      subtitleLabel: String(request.subtitleLabel || ""),
      assets: assetsFrom(request),
    });
  });

  ipcMain.handle("downloads:pause", (_event, options) => engine.pause(id(options)));
  ipcMain.handle("downloads:resume", (_event, options) => engine.resume(id(options)));

  ipcMain.handle("downloads:cancel", (_event, options) => {
    const downloadId = id(options);
    if (store.get(downloadId)?.state === "ready") throw new Error("A ready download cannot be cancelled. Remove it instead.");
    engine.remove(downloadId);
  });

  ipcMain.handle("downloads:remove", async (_event, options) => {
    const downloadId = id(options);
    // The player closes before its files go.
    await stopLocalPlayback(downloadId).catch(() => {});
    engine.remove(downloadId);
  });

  ipcMain.handle("downloads:storage", async () => {
    const stats = await fs.promises.statfs(root);
    return { freeBytes: Number(stats.bavail) * Number(stats.bsize), usedBytes: folderSize(root) };
  });

  ipcMain.handle("downloads:saveProgress", (_event, options) => {
    const downloadId = id(options);
    if (!Number.isFinite(Number(options?.positionS)) || !Number.isFinite(Number(options?.durationS))) {
      throw new Error("The progress record is incomplete.");
    }
    store.saveProgress(downloadId, options.positionS, options.durationS, options.subtitleLang);
  });

  ipcMain.handle("downloads:loadProgress", (_event, options) => {
    const progress = store.loadProgress(id(options));
    return progress ? { found: true, ...progress } : { found: false };
  });

  ipcMain.handle("downloads:localPlayablePath", (_event, options) => {
    const files = store.readyFiles(id(options));
    if (!files) throw new Error("That download is not ready for offline playback.");
    return files;
  });

  ipcMain.handle("downloads:relocate", (_event, options) => {
    const downloadId = id(options);
    const season = Number(options?.season);
    const episode = Number(options?.episode);
    if (!options?.seriesId || !Number.isInteger(season) || !Number.isInteger(episode)) throw new Error("The move is incomplete.");
    store.update(downloadId, (record) => {
      record.seriesId = String(options.seriesId);
      record.season = Math.max(0, season);
      record.episode = Math.max(0, episode);
      record.subtitleLabel = String(options.subtitleLabel || `S${season} E${episode}`);
    });
    broadcast();
  });

  // A subtitle picked online replaces the download's own in that language.
  ipcMain.handle("downloads:replaceSubtitle", (_event, options) => {
    const downloadId = id(options);
    const lang = String(options?.lang || "").toLowerCase();
    const text = String(options?.text ?? "");
    if (!/^[a-z]{2}$/.test(lang) || !text.includes("-->") || text.length > 4 * 1024 * 1024) throw new Error("The subtitle is incomplete.");
    const record = store.get(downloadId);
    if (!record || record.state !== "ready") throw new Error("The subtitle could not be saved with the download.");
    const existing = record.assets.find((asset) => asset.lang === lang);
    const name = existing?.diskName || diskName(lang);
    const file = path.join(store.readyDir(downloadId), name);
    fs.writeFileSync(`${file}.tmp`, text);
    fs.renameSync(`${file}.tmp`, file);
    const size = fs.statSync(file).size;
    store.update(downloadId, (r) => {
      r.assets = r.assets.filter((asset) => asset.lang !== lang);
      r.assets.push({ urlPath: existing?.urlPath || `/local/subtitles/${lang}`, diskName: name, sizeBytes: size, sha256: "", lang, receivedBytes: size, done: true });
    });
  });

  // A PC is on a fixed line: no Wi-Fi rule.
  ipcMain.handle("downloads:getNetworkRule", () => ({ wifiOnly: false, waitingForWifi: false }));
  ipcMain.handle("downloads:setNetworkRule", () => ({ wifiOnly: false, waitingForWifi: false }));

  ipcMain.handle("downloads:folder", () => ({ path: root }));
  ipcMain.handle("downloads:openFolder", async () => {
    fs.mkdirSync(root, { recursive: true });
    const error = await shell.openPath(root);
    return error ? { ok: false, error } : { ok: true };
  });

  engine.start();

  return {
    store,
    engine,
    /** The player's view of a ready download (mpv:playLocal). */
    resolve(downloadId) {
      const record = store.get(downloadId);
      const files = store.readyFiles(downloadId);
      if (!record || !files) return null;
      return { record, files, progress: store.loadProgress(downloadId) };
    },
    saveProgress(downloadId, positionS, durationS) {
      const previous = store.loadProgress(downloadId);
      store.saveProgress(downloadId, positionS, durationS, previous?.subtitleLang || "");
      broadcast();
    },
    stop() {
      engine.stop();
    },
  };
}
