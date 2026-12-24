import { BrowserWindow, shell } from "electron";

export function createMainBrowserWindow({ iconPath, preloadPath }) {
  const window = new BrowserWindow({
    icon: iconPath,
    width: 1400,
    height: 900,
    minWidth: 760,
    minHeight: 600,
    x: 100,
    y: 100,
    show: true,
    autoHideMenuBar: true,
    backgroundColor: "#101112",
    titleBarStyle: "hidden",
    titleBarOverlay: {
      // The title bar and the header under it are one colour (cinema canvas).
      color: "#101112",
      symbolColor: "#dadbdf",
      height: 40,
    },
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // Trailers, IMDb and sign-in links open in the default browser, not in a
  // bare second window.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });

  // Keep the native MPV child and transparent HUD aligned to the same origin.
  window.removeMenu();
  return window;
}
