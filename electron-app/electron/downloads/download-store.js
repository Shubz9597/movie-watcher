// Desktop downloads (the phone's TorWatchDownloads on Windows): one JSON file
// with the records, their files and local playback positions, beside the
// files themselves. The same states, reasons and fields as the iPhone and
// Android stores, so the shared Downloads screen works unchanged.
//
//  - Files live in <root>/staging/<id>/ while they arrive and move to
//    <root>/ready/<id>/ once every file passed its size and SHA-256 check (a
//    rename, so a ready download is never half there).
//  - Every change is written whole to state.json.tmp and renamed over
//    state.json: a crash leaves the old or the new state, never a torn one.
import fs from "node:fs";
import path from "node:path";

export const STATES = ["queued", "downloading", "paused", "verifying", "ready", "failed"];

/** Only [A-Za-z0-9-] reach a path: a hostile id cannot leave the root. */
export function safeId(id) {
  return String(id).replace(/[^A-Za-z0-9-]/g, "-");
}

/** video / subtitles.<lang>: no extension, mpv probes the content. */
export function diskName(lang) {
  return lang ? `subtitles.${lang}` : "video";
}

const clone = (value) => JSON.parse(JSON.stringify(value));

export function totalBytes(record) {
  return record.assets.reduce((sum, asset) => sum + asset.sizeBytes, 0);
}

export function receivedBytes(record) {
  return record.assets.reduce((sum, asset) => sum + (asset.done ? asset.sizeBytes : asset.receivedBytes || 0), 0);
}

export class DownloadStore {
  constructor(root) {
    this.root = root;
    this.stateFile = path.join(root, "state.json");
    this.records = new Map();
    this.progress = new Map();
    fs.mkdirSync(root, { recursive: true });
    this.load();
  }

  stagingDir(id) {
    return path.join(this.root, "staging", safeId(id));
  }

  readyDir(id) {
    return path.join(this.root, "ready", safeId(id));
  }

  list() {
    return [...this.records.values()].sort((a, b) => a.createdAt - b.createdAt).map(clone);
  }

  get(id) {
    const record = this.records.get(id);
    return record ? clone(record) : null;
  }

  upsert(record) {
    this.records.set(record.downloadId, { ...clone(record), updatedAt: Date.now() });
    this.save();
  }

  update(id, change) {
    const record = this.records.get(id);
    if (!record) return null;
    change(record);
    record.updatedAt = Date.now();
    this.save();
    return clone(record);
  }

  /** Byte counts change many times a second: kept in memory, written only when `persist`. */
  setReceived(id, urlPath, bytes, persist) {
    const asset = this.records.get(id)?.assets.find((candidate) => candidate.urlPath === urlPath);
    if (!asset) return;
    asset.receivedBytes = bytes;
    if (persist) this.save();
  }

  setState(id, state, reason = "") {
    this.update(id, (record) => {
      record.state = state;
      record.reason = reason;
    });
  }

  delete(id) {
    this.records.delete(id);
    this.progress.delete(id);
    this.save();
  }

  saveProgress(id, positionS, durationS, subtitleLang = "") {
    this.progress.set(id, {
      positionS: Math.max(0, Number(positionS) || 0),
      durationS: Math.max(0, Number(durationS) || 0),
      subtitleLang: String(subtitleLang || ""),
      updatedAt: Date.now() / 1000,
    });
    this.save();
  }

  loadProgress(id) {
    return this.progress.get(id) || null;
  }

  /** The ready download's video and subtitle files (null unless ready). */
  readyFiles(id) {
    const record = this.records.get(id);
    if (!record || record.state !== "ready") return null;
    const dir = this.readyDir(id);
    const video = record.assets.find((asset) => !asset.lang);
    if (!video) return null;
    return {
      videoPath: path.join(dir, video.diskName),
      subtitles: record.assets.filter((asset) => asset.lang).map((asset) => ({ lang: asset.lang, path: path.join(dir, asset.diskName) })),
    };
  }

  load() {
    try {
      const json = JSON.parse(fs.readFileSync(this.stateFile, "utf8"));
      for (const raw of Array.isArray(json.records) ? json.records : []) {
        if (!raw?.downloadId) continue;
        this.records.set(raw.downloadId, {
          downloadId: String(raw.downloadId),
          instanceId: String(raw.instanceId || ""),
          origin: String(raw.origin || ""),
          clientId: String(raw.clientId || ""),
          seriesId: String(raw.seriesId || ""),
          season: Number(raw.season) || 0,
          episode: Number(raw.episode) || 0,
          title: String(raw.title || ""),
          posterUrl: String(raw.posterUrl || ""),
          subtitleLabel: String(raw.subtitleLabel || ""),
          state: STATES.includes(raw.state) ? raw.state : "queued",
          reason: String(raw.reason || ""),
          assets: (Array.isArray(raw.assets) ? raw.assets : []).map((asset) => ({
            urlPath: String(asset.urlPath),
            diskName: String(asset.diskName),
            sizeBytes: Number(asset.sizeBytes) || 0,
            sha256: String(asset.sha256 || ""),
            lang: String(asset.lang || ""),
            receivedBytes: Number(asset.receivedBytes) || 0,
            done: asset.done === true,
          })),
          createdAt: Number(raw.createdAt) || Date.now(),
          updatedAt: Number(raw.updatedAt) || Date.now(),
        });
      }
      for (const [id, value] of Object.entries(json.progress || {})) {
        this.progress.set(id, {
          positionS: Number(value?.positionS) || 0,
          durationS: Number(value?.durationS) || 0,
          subtitleLang: String(value?.subtitleLang || ""),
          updatedAt: Number(value?.updatedAt) || 0,
        });
      }
    } catch {
      // Missing or unreadable: the list starts empty; files stay on disk.
    }
  }

  save() {
    const json = {
      records: [...this.records.values()],
      progress: Object.fromEntries(this.progress),
    };
    const tmp = `${this.stateFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(json));
    fs.renameSync(tmp, this.stateFile);
  }
}
