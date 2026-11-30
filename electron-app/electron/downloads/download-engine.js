// The desktop downloader: the Android DownloadEngine's behaviour in the main
// process (same rules, so every platform's Downloads behaves alike).
//
//  - One download at a time, oldest first: each episode finishes (and can
//    be watched) while the next one downloads.
//  - A download handed over while the server still prepares it asks for its
//    manifest (the server waits up to 240 s per request) until it is ready.
//  - Transfers resume where they stopped (HTTP Range), a video in 4 parts at
//    once; every file is checked against the manifest's size and SHA-256
//    before the download is ready, and staging is renamed into ready/.
//  - Connection drops retry from the bytes received, 15 s ... 4 min apart,
//    12 times.
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { diskName, receivedBytes, totalBytes } from "./download-store.js";

const MAX_RETRIES = 12;
const MANIFEST_WAIT_SECONDS = 240;
const PART_COUNT = 4;
const MIN_PARTED_BYTES = 64 * 1024 * 1024;

class Stopped extends Error {}
class ServerError extends Error {
  constructor(reason, retryable) {
    super(reason);
    this.reason = reason;
    this.retryable = retryable;
  }
}

/** The server's manifest → the files to fetch, or null when malformed. */
export function manifestAssets(json) {
  if (json?.manifestVersion !== 1) return null;
  const video = json.video;
  const valid = (asset) => typeof asset?.path === "string" && asset.path.startsWith("/v1/downloads/jobs/")
    && Number(asset.sizeBytes) > 0 && typeof asset.sha256 === "string" && /^[0-9a-fA-F]{64}$/.test(asset.sha256);
  if (!valid(video)) return null;
  const assets = [{ urlPath: video.path, diskName: diskName(""), sizeBytes: Number(video.sizeBytes), sha256: video.sha256.toLowerCase(), lang: "", receivedBytes: 0, done: false }];
  for (const sub of Array.isArray(json.subtitles) ? json.subtitles : []) {
    const lang = String(sub?.lang || "").toLowerCase();
    if (!/^[a-z]{2}$/.test(lang) || !valid(sub)) return null;
    assets.push({ urlPath: sub.path, diskName: diskName(lang), sizeBytes: Number(sub.sizeBytes), sha256: sub.sha256.toLowerCase(), lang, receivedBytes: 0, done: false });
  }
  return assets;
}

export function partRanges(size) {
  const step = Math.ceil(size / PART_COUNT);
  const ranges = [];
  for (let k = 0; k < PART_COUNT; k++) {
    const first = k * step;
    const last = Math.min(size, first + step) - 1;
    if (first <= last) ranges.push([first, last]);
  }
  return ranges;
}

export async function sha256File(file) {
  const hash = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 4 * 1024 * 1024 })) hash.update(chunk);
  return hash.digest("hex");
}

export class DownloadEngine {
  constructor(store, { fetchImpl = fetch, onChange = () => {}, log = () => {}, retryBaseMs = 15_000 } = {}) {
    this.store = store;
    this.fetch = fetchImpl;
    this.onChange = onChange;
    this.log = log;
    this.retryBaseMs = retryBaseMs;
    this.current = null;
    this.controllers = new Map();
    this.stopRequests = new Set();
    this.speeds = new Map();
    this.attempts = 0;
    this.wakeup = null;
    this.running = false;
    this.progressState = { sampleAt: 0, sampleBytes: 0, savedAt: 0, emitAt: 0 };
  }

  start() {
    if (this.running) return;
    this.running = true;
    // A download being checked when the app quit is checked again.
    for (const record of this.store.list()) {
      if (record.state === "verifying") this.store.setState(record.downloadId, "downloading");
    }
    void this.loop();
  }

  stop() {
    this.running = false;
    for (const controller of this.controllers.values()) controller.abort();
    this.wake();
  }

  emit() {
    try {
      this.onChange();
    } catch {
      // A closed window must not stop the downloader.
    }
  }

  // ---- API (the plugin's methods) -----------------------------------------

  enqueue(request) {
    const existing = this.store.get(request.downloadId);
    if (existing) {
      // Already handed over: only a missing manifest is filled in.
      if (existing.assets.length === 0 && request.assets.length > 0) {
        this.store.update(request.downloadId, (record) => { record.assets = request.assets; });
        this.wake();
        this.emit();
      }
      return;
    }
    const now = Date.now();
    this.store.upsert({ ...request, state: "queued", reason: "", createdAt: now, updatedAt: now });
    this.wake();
    this.emit();
  }

  halt(id) {
    this.stopRequests.add(id);
    this.controllers.get(id)?.abort();
  }

  pause(id) {
    this.halt(id);
    this.store.setState(id, "paused");
    this.wake();
    this.emit();
  }

  resume(id) {
    const record = this.store.get(id);
    if (!record) return;
    if (record.state === "failed" && record.reason === "verification_failed") {
      // Never reuse a damaged file.
      fs.rmSync(this.store.stagingDir(id), { recursive: true, force: true });
      this.store.update(id, (r) => r.assets.forEach((asset) => { asset.receivedBytes = 0; asset.done = false; }));
    }
    if (record.state !== "ready") this.store.setState(id, "queued");
    this.stopRequests.delete(id);
    this.attempts = 0;
    this.wake();
    this.emit();
  }

  /** Cancels and forgets a download: its transfer stops, its files go. */
  remove(id) {
    this.halt(id);
    this.store.delete(id);
    fs.rmSync(this.store.stagingDir(id), { recursive: true, force: true });
    fs.rmSync(this.store.readyDir(id), { recursive: true, force: true });
    this.speeds.delete(id);
    this.wake();
    this.emit();
  }

  metrics(id) {
    const speed = this.speeds.get(id) || 0;
    if (speed < 1024) return { bytesPerSecond: 0, etaSeconds: undefined };
    const record = this.store.get(id);
    if (!record) return { bytesPerSecond: 0, etaSeconds: undefined };
    const remaining = Math.max(0, totalBytes(record) - receivedBytes(record));
    return { bytesPerSecond: Math.round(speed), etaSeconds: Math.min(30 * 24 * 3600, Math.floor(remaining / speed) + 1) };
  }

  hasWork() {
    return this.store.list().some((record) => ["queued", "downloading", "verifying"].includes(record.state));
  }

  // ---- The worker ----------------------------------------------------------

  wake() {
    const resolve = this.wakeup;
    this.wakeup = null;
    resolve?.();
  }

  sleep(ms) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.wakeup === done) this.wakeup = null;
        resolve();
      }, ms);
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      this.wakeup = done;
    });
  }

  async loop() {
    while (this.running) {
      const records = this.store.list();
      const next = records.find((record) => record.state === "downloading") || records.find((record) => record.state === "queued");
      if (!next) {
        await this.sleep(60_000);
        continue;
      }
      const id = next.downloadId;
      this.stopRequests.delete(id);
      this.current = id;
      try {
        await this.run(id);
      } catch (error) {
        this.log("warn", "download stopped unexpectedly", { message: String(error?.message || error) });
      } finally {
        this.current = null;
        this.controllers.delete(id);
        this.speeds.delete(id);
      }
      this.emit();
    }
  }

  async run(id) {
    this.progressState = { sampleAt: 0, sampleBytes: 0, savedAt: 0, emitAt: 0 };
    this.controllers.set(id, new AbortController());
    this.store.setState(id, "downloading");
    this.emit();
    try {
      if (!this.store.get(id)?.assets.length && !(await this.awaitManifest(id))) return;
      const record = this.store.get(id);
      if (!record) return;
      for (const asset of record.assets) {
        if (!asset.done) await this.transfer(record, asset);
      }
      await this.finalize(id);
      this.attempts = 0;
    } catch (error) {
      if (error instanceof Stopped || this.stopRequests.has(id)) return;
      if (error instanceof ServerError) await this.retryOrFail(id, error.reason, error.retryable);
      else await this.retryOrFail(id, "network_failed", true);
    }
  }

  async retryOrFail(id, reason, retryable) {
    this.attempts += 1;
    if (!retryable || this.attempts > MAX_RETRIES) {
      this.attempts = 0;
      if (this.store.get(id)) this.store.setState(id, "failed", reason);
      this.emit();
      return;
    }
    this.emit();
    await this.sleep(Math.min(240_000, this.retryBaseMs * 2 ** (this.attempts - 1)));
  }

  checkStop(id) {
    if (!this.running || this.stopRequests.has(id) || this.store.get(id)?.state !== "downloading") throw new Stopped();
  }

  signal(id, timeoutMs) {
    const controller = this.controllers.get(id);
    const signals = [AbortSignal.timeout(timeoutMs)];
    if (controller) signals.push(controller.signal);
    return AbortSignal.any(signals);
  }

  url(record, urlPath, extra = "") {
    return `${record.origin.replace(/\/+$/, "")}${urlPath}?clientId=${encodeURIComponent(record.clientId)}${extra}`;
  }

  /** Asks for the manifest until the server has prepared the package. */
  async awaitManifest(id) {
    for (;;) {
      this.checkStop(id);
      const record = this.store.get(id);
      if (!record) return false;
      const response = await this.fetch(
        this.url(record, `/v1/downloads/jobs/${encodeURIComponent(id)}/manifest`, `&wait=${MANIFEST_WAIT_SECONDS}`),
        { signal: this.signal(id, (MANIFEST_WAIT_SECONDS + 60) * 1000), cache: "no-store" },
      );
      if (response.status === 200) {
        const assets = manifestAssets(await response.json());
        if (!assets) throw new ServerError("server_error", false);
        this.store.update(id, (r) => { r.assets = assets; });
        this.emit();
        return true;
      }
      await response.body?.cancel().catch(() => {});
      if (response.status === 202) {
        await this.sleep(2_000);
        continue;
      }
      if (response.status === 410 || response.status === 404) throw new ServerError("server_failed", false);
      throw new ServerError("server_error", response.status >= 500);
    }
  }

  async transfer(record, asset) {
    const id = record.downloadId;
    const dir = this.store.stagingDir(id);
    await fsp.mkdir(dir, { recursive: true });
    const file = path.join(dir, asset.diskName);
    const url = this.url(record, asset.urlPath);
    const whole = fs.existsSync(file) && fs.statSync(file).size === asset.sizeBytes;
    if (!whole && !asset.lang && asset.sizeBytes >= MIN_PARTED_BYTES) {
      await this.transferParts(id, asset, url, dir, file);
    } else if (!whole) {
      await this.fetchRange(id, url, file, 0, asset.sizeBytes - 1, (bytes) => this.progress(id, asset.urlPath, bytes));
    }
    if (fs.statSync(file).size !== asset.sizeBytes) throw new Error("incomplete");
    this.store.update(id, (r) => {
      const target = r.assets.find((candidate) => candidate.urlPath === asset.urlPath);
      if (target) {
        target.receivedBytes = asset.sizeBytes;
        target.done = true;
      }
    });
    this.emit();
  }

  async transferParts(id, asset, url, dir, file) {
    const ranges = partRanges(asset.sizeBytes);
    const parts = ranges.map((_, k) => path.join(dir, `${asset.diskName}.part${k}`));
    const received = parts.map((part) => (fs.existsSync(part) ? fs.statSync(part).size : 0));
    const results = await Promise.allSettled(ranges.map(([first, last], k) => this.fetchRange(id, url, parts[k], first, last, (bytes) => {
      received[k] = bytes;
      this.progress(id, asset.urlPath, received.reduce((sum, value) => sum + value, 0));
    })));
    const failure = results.find((result) => result.status === "rejected");
    if (failure) throw failure.reason;
    // Every part complete: joined into the video.
    const joining = `${file}.joining`;
    const out = fs.createWriteStream(joining);
    for (const part of parts) {
      for await (const chunk of fs.createReadStream(part, { highWaterMark: 4 * 1024 * 1024 })) {
        if (!out.write(chunk)) await new Promise((resolve) => out.once("drain", resolve));
      }
    }
    await new Promise((resolve, reject) => out.end((error) => (error ? reject(error) : resolve())));
    if (fs.statSync(joining).size !== asset.sizeBytes) {
      fs.rmSync(joining, { force: true });
      throw new Error("joined parts are the wrong size");
    }
    fs.rmSync(file, { force: true });
    fs.renameSync(joining, file);
    for (const part of parts) fs.rmSync(part, { force: true });
  }

  /** Bytes [first, last] of url into file, continuing from what it has. */
  async fetchRange(id, url, file, first, last, onBytes) {
    const length = last - first + 1;
    let have = fs.existsSync(file) ? fs.statSync(file).size : 0;
    if (have > length) {
      fs.rmSync(file, { force: true });
      have = 0;
    }
    if (have === length) {
      onBytes(have);
      return;
    }
    this.checkStop(id);
    const response = await this.fetch(url, {
      headers: { Range: `bytes=${first + have}-${last}` },
      // Silent this long: give up and resume from what arrived.
      signal: this.signal(id, 6 * 60 * 60_000),
      cache: "no-store",
    });
    if (response.status === 200) {
      // The server ignored the range: only a whole-file request can use it.
      if (first !== 0) {
        await response.body?.cancel().catch(() => {});
        throw new ServerError("server_error", true);
      }
      have = 0;
    } else if (response.status !== 206) {
      await response.body?.cancel().catch(() => {});
      throw new ServerError("server_error", response.status >= 500);
    }
    const handle = await fsp.open(file, have > 0 ? "a" : "w");
    let written = have;
    let lastCheck = 0;
    try {
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = value.byteLength > length - written ? value.subarray(0, length - written) : value;
        await handle.write(chunk);
        written += chunk.byteLength;
        const now = Date.now();
        if (now - lastCheck >= 500) {
          lastCheck = now;
          onBytes(written);
          try {
            this.checkStop(id);
          } catch (error) {
            await reader.cancel().catch(() => {});
            throw error;
          }
        }
        if (written >= length) {
          await reader.cancel().catch(() => {});
          break;
        }
      }
    } finally {
      await handle.close();
    }
    onBytes(written);
    if (written !== length) throw new Error("connection ended early");
  }

  // Progress of the asset being transferred (all its parts together).
  progress(id, urlPath, received) {
    const now = Date.now();
    const state = this.progressState;
    if (state.sampleAt === 0 || received < state.sampleBytes) {
      state.sampleAt = now;
      state.sampleBytes = received;
    } else if (now - state.sampleAt >= 1000) {
      const instant = ((received - state.sampleBytes) * 1000) / (now - state.sampleAt);
      const previous = this.speeds.get(id);
      this.speeds.set(id, previous == null ? instant : previous * 0.7 + instant * 0.3);
      state.sampleAt = now;
      state.sampleBytes = received;
    }
    const persist = now - state.savedAt >= 5_000;
    if (persist) state.savedAt = now;
    this.store.setReceived(id, urlPath, received, persist);
    if (now - state.emitAt < 500) return;
    state.emitAt = now;
    this.emit();
  }

  /** Every file checked, then staging renamed into ready/. */
  async finalize(id) {
    const record = this.store.get(id);
    if (!record) return;
    this.store.setState(id, "verifying");
    this.emit();
    const staging = this.store.stagingDir(id);
    for (const asset of record.assets) {
      const actual = await sha256File(path.join(staging, asset.diskName)).catch(() => null);
      if (actual !== asset.sha256.toLowerCase()) {
        this.store.setState(id, "failed", "verification_failed");
        this.emit();
        throw new Stopped();
      }
    }
    const ready = this.store.readyDir(id);
    await fsp.mkdir(path.dirname(ready), { recursive: true });
    await fsp.rm(ready, { recursive: true, force: true });
    try {
      await fsp.rename(staging, ready);
    } catch {
      this.store.setState(id, "failed", "storage_failed");
      this.emit();
      throw new Stopped();
    }
    this.store.setState(id, "ready");
    this.emit();
  }
}
