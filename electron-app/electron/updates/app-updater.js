// Windows app updates (TorWatch 2). Every push to main publishes a GitHub
// release with latest.yml and the installer (CI "Apps" workflow);
// electron-updater checks it at start and every few hours, downloads new
// builds in the background (verified by the SHA-512 in latest.yml) and
// installs on the next quit. The renderer's banner offers Restart now.
//
// State sent to the renderer matches src/lib/app-updates.ts UpdateState.
import { app, BrowserWindow } from "electron";
import electronUpdater from "electron-updater";

// electron-updater creates its updater on first use (and throws for an
// invalid app version): only a packaged Windows build touches it.
let autoUpdater = null;

export const UPDATE_FEED_URL = "https://github.com/Shubz9597/movie-watcher/releases/latest/download";
const FIRST_CHECK_MS = 15_000;
const CHECK_EVERY_MS = 4 * 60 * 60_000;

/** 2.0.15 → 15: the build number every platform of one push shares. */
export function buildOfVersion(version) {
  const match = /^\d+\.\d+\.(\d+)$/.exec(String(version || ""));
  return match ? Number(match[1]) : 0;
}

function offerOf(info) {
  return { platform: "windows", version: String(info?.version || ""), build: buildOfVersion(info?.version) };
}

export function registerAppUpdater(ipcMain, { log = () => {} } = {}) {
  let state = { phase: "none" };
  let enabled = false;

  const publish = (next) => {
    state = next;
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send("updates:state", state);
    }
  };

  const check = async () => {
    if (!enabled || state.phase === "ready") return;
    try {
      await autoUpdater.checkForUpdates();
    } catch (error) {
      log("warn", "update check failed", { message: String(error?.message || error) });
    }
  };

  ipcMain.handle("updates:get-state", () => state);
  ipcMain.handle("updates:check", () => check());
  ipcMain.handle("updates:restart", () => {
    if (state.phase !== "ready" || !autoUpdater) return;
    log("info", "restarting to install update", { version: state.offer.version });
    // Silent install, then start TorWatch again.
    setImmediate(() => autoUpdater.quitAndInstall(true, true));
  });

  return {
    start() {
      // Development runs and non-Windows builds have no installer to update.
      if (!app.isPackaged || process.platform !== "win32" || process.env.TORWATCH_DISABLE_UPDATES === "1") return;
      try {
        ({ autoUpdater } = electronUpdater);
      } catch (error) {
        log("error", "updates unavailable", { message: String(error?.message || error) });
        return;
      }
      enabled = true;
      autoUpdater.setFeedURL({ provider: "generic", url: UPDATE_FEED_URL });
      autoUpdater.autoDownload = true;
      autoUpdater.autoInstallOnAppQuit = true;
      autoUpdater.allowDowngrade = false;
      autoUpdater.logger = {
        info: (message) => log("info", String(message)),
        warn: (message) => log("warn", String(message)),
        error: (message) => log("error", String(message)),
        debug: () => {},
      };
      autoUpdater.on("update-available", (info) => {
        log("info", "update available", { version: info?.version });
        publish({ phase: "downloading", offer: offerOf(info), percent: null });
      });
      autoUpdater.on("download-progress", (progress) => {
        if (state.phase !== "downloading") return;
        publish({ ...state, percent: Number.isFinite(progress?.percent) ? progress.percent : null });
      });
      autoUpdater.on("update-downloaded", (info) => {
        log("info", "update downloaded", { version: info?.version });
        publish({ phase: "ready", offer: offerOf(info) });
      });
      autoUpdater.on("update-not-available", () => {
        if (state.phase !== "ready") publish({ phase: "none" });
      });
      autoUpdater.on("error", (error) => {
        if (state.phase === "ready") return;
        const offer = "offer" in state ? state.offer : { platform: "windows", version: "", build: 0 };
        publish({ phase: "failed", offer, message: String(error?.message || error).slice(0, 200) });
      });
      setTimeout(() => void check(), FIRST_CHECK_MS);
      setInterval(() => void check(), CHECK_EVERY_MS);
    },
  };
}
