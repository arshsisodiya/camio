import { app, BrowserWindow, dialog, ipcMain, Menu, Tray, nativeImage } from "electron";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "fs";
import { execFile } from "child_process";
import { createConnection, Socket } from "net";
import { tmpdir } from "os";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { promisify } from "util";
import {
  getDevices,
  getDevicesAsync,
  getCameraSizes,
  startStream,
  restartStream,
  getVirtualCameraConsumers,
  updateLiveEffects,
  sendCameraControl,
  stopStream,
  isRunning,
  getCurrentConfig,
  getFxStats,
  setLivePowerMode,
  adbConnect,
  adbConnectDetailed,
  adbPair,
  adbDisconnect,
  adbKillServer,
  autoConnectWirelessDevicesAsync,
  getLastConnection,
  clearLastConnection,
  startQrPairing,
  getQrPairingStatus,
  cancelQrPairing,
  getRuntimeInfoAsync,
  getStatePaths,
  measureWirelessLatency,
  getFxPreviewSocketPath,
  isLiveEffectsOptions,
  isStartStreamOptions,
  watchAdbDevices,
  getDeviceThermalInfo,
  createThermalGuardState,
  evaluateThermalGuard,
  type VideoQuality,
} from "../utils.js";

// ESM polyfill for __dirname
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let closePromptOpen = false;
let suppressAutoConnect = false;
let stopDeviceWatcher: (() => void) | null = null;

const isDev = process.env.NODE_ENV === "development";
type AppTheme = "dark" | "light";

const THEME_BG_COLOR: Record<AppTheme, string> = {
  dark: "#090D19",
  light: "#F8FAFF",
};

function getThemeFilePath(): string {
  return join(getStatePaths().directory, "theme");
}

function loadSavedTheme(): AppTheme {
  try {
    const raw = readFileSync(getThemeFilePath(), "utf-8").trim();
    return raw === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

function saveTheme(theme: AppTheme): void {
  try {
    const dir = getStatePaths().directory;
    mkdirSync(dir, { recursive: true });
    writeFileSync(getThemeFilePath(), theme, "utf-8");
  } catch {
    // Ignore theme persistence errors
  }
}

let currentTheme: AppTheme = loadSavedTheme();
const iconCache: Partial<Record<AppTheme, Electron.NativeImage>> = {};
const trayIconCache: Partial<Record<AppTheme, Electron.NativeImage>> = {};

function getAppIcon(theme: AppTheme = currentTheme): Electron.NativeImage | undefined {
  const cached = iconCache[theme];
  if (cached) return cached;

  const fileName = theme === "light" ? "icon-light.png" : "icon.png";
  const candidates = [
    join(__dirname, fileName),
    join(__dirname, "..", "..", fileName),
  ];
  if (theme === "light") {
    candidates.push(join(__dirname, "icon.png"), join(__dirname, "..", "..", "icon.png"));
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      const img = nativeImage.createFromPath(candidate);
      if (!img.isEmpty()) {
        iconCache[theme] = img;
        return img;
      }
    }
  }
  return undefined;
}

function getTrayIcon(theme: AppTheme = currentTheme): Electron.NativeImage | undefined {
  const cached = trayIconCache[theme];
  if (cached) return cached;

  const appIcon = getAppIcon(theme);
  if (!appIcon) return undefined;
  const traySize = process.platform === "linux" ? 22 : 16;
  const resized = appIcon.resize({ width: traySize, height: traySize });
  trayIconCache[theme] = resized;
  return resized;
}

function applyAppIcon(theme: AppTheme) {
  if (theme === currentTheme) return;
  currentTheme = theme;
  saveTheme(theme);

  const appIcon = getAppIcon(theme);
  if (!appIcon) return;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setBackgroundColor(THEME_BG_COLOR[theme]);
    mainWindow.setIcon(appIcon);
  }
  if (tray && !tray.isDestroyed()) {
    const trayIcon = getTrayIcon(theme);
    if (trayIcon) tray.setImage(trayIcon);
  }
  if (app.dock) {
    app.dock.setIcon(appIcon);
  }
}

function showMainWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  } else {
    createWindow();
  }
}

function createWindow() {
  const appIcon = getAppIcon();
  mainWindow = new BrowserWindow({
    width: 1100,
    height: 750,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: "Camio",
    backgroundColor: THEME_BG_COLOR[currentTheme],
    ...(appIcon ? { icon: appIcon } : {}),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: join(__dirname, "preload.cjs"),
    },
  });

  mainWindow.once("ready-to-show", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
    }
    if (isDev && mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDevToolsOpened()) {
      mainWindow.webContents.openDevTools();
    }
  });

  // Load the HTML file
  const htmlPath = join(__dirname, "renderer/index.html");
  mainWindow.loadFile(htmlPath);

  mainWindow.on("close", (event) => {
    if (isQuitting || !tray) return;
    event.preventDefault();
    if (closePromptOpen || !mainWindow || mainWindow.isDestroyed()) return;
    closePromptOpen = true;
    const streamActive = isRunning() !== null;
    void dialog.showMessageBox(mainWindow, {
      type: "question",
      title: "Close Camio",
      message: "How would you like to close Camio?",
      detail: streamActive
        ? "Your camera stream is currently live. You can keep it running in the system tray or quit and stop the camera."
        : "You can keep Camio running in the system tray for quick access or quit completely.",
      buttons: ["Keep in Background", "Quit Camio", "Cancel"],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    }).then(({ response }) => {
      closePromptOpen = false;
      if (isQuitting) return;
      if (response === 0) {
        mainWindow?.hide();
      } else if (response === 1) {
        isQuitting = true;
        stopStream();
        app.quit();
      }
    }).catch(() => {
      closePromptOpen = false;
    });
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  // Hide menu bar on Linux
  mainWindow.setMenuBarVisibility(false);
}

function updateTrayMenu() {
  if (!tray) return;
  const runningPid = isRunning();
  const running = runningPid !== null;
  const cfg = getCurrentConfig();
  const statusLabel = running
    ? `● LIVE${cfg.res ? ` • ${cfg.res} @ ${cfg.fps || "30"}fps` : ""}`
    : "○ Ready";

  const contextMenu = Menu.buildFromTemplate([
    { label: statusLabel, enabled: false },
    { type: "separator" },
    {
      label: "Open Camio",
      click: () => showMainWindow(),
    },
    { type: "separator" },
    {
      label: "Start Camera",
      enabled: !running,
      click: async () => {
        try {
          const devices = getDevices().filter((d) => d.state === "device");
          if (devices.length > 0) {
            const serial = devices[0].serial;
            const cameras = getCameraSizes(serial);
            const camIds = Object.keys(cameras);
            if (camIds.length > 0) {
              const cameraId = camIds.find((id) => cameras[id].facing === "back") ?? camIds[0];
              const cam = cameras[cameraId];
              const resolution = cam.resolutions.includes("1920x1080") ? "1920x1080" : cam.resolutions[0];
              const fps = cam.fps.includes("30") ? "30" : (cam.fps[0] ?? "30");
              await startStream({ cameraId, resolution, fps, serial });
              updateTrayMenu();
            }
          }
        } catch {
          updateTrayMenu();
        }
      },
    },
    {
      label: "Stop Camera",
      enabled: running,
      click: () => {
        stopStream();
        updateTrayMenu();
      },
    },
    { type: "separator" },
    {
      label: "Quit",
      click: () => {
        isQuitting = true;
        stopStream();
        app.quit();
      },
    },
  ]);

  tray.setToolTip(running ? `Camio — ${statusLabel}` : "Camio");
  tray.setContextMenu(contextMenu);
}

function createTray() {
  const cachedTrayIcon = getTrayIcon();
  let icon: Electron.NativeImage;
  if (cachedTrayIcon) {
    icon = cachedTrayIcon;
  } else {
    const size = 16;
    const bitmap = Buffer.alloc(size * size * 4);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const index = (y * size + x) * 4;
        const insideBody = x >= 2 && x <= 13 && y >= 4 && y <= 12;
        const insideLens = (x - 8) ** 2 + (y - 8) ** 2 <= 9;
        bitmap[index] = insideLens ? 24 : 94;
        bitmap[index + 1] = insideLens ? 24 : 197;
        bitmap[index + 2] = insideLens ? 24 : 34;
        bitmap[index + 3] = insideBody ? 255 : 0;
      }
    }
    icon = nativeImage.createFromBitmap(bitmap, { width: size, height: size, scaleFactor: 1 });
  }
  tray = new Tray(icon);
  updateTrayMenu();

  tray.on("click", () => {
    showMainWindow();
  });
}

// IPC Handlers - expose utils to renderer
function setupIPC() {
  let autoConnectPromise: Promise<string[]> | null = null;
  const triggerBackgroundAutoConnect = () => {
    if (suppressAutoConnect || autoConnectPromise) return;
    autoConnectPromise = autoConnectWirelessDevicesAsync().finally(() => {
      autoConnectPromise = null;
    });
  };

  ipcMain.handle("get-devices", () => {
    triggerBackgroundAutoConnect();
    return getDevicesAsync();
  });

  ipcMain.handle("get-cameras", (_event: Electron.IpcMainInvokeEvent, serial?: string) => {
    return getCameraSizes(serial);
  });

  let thermalGuardState = createThermalGuardState();

  ipcMain.handle("get-status", () => {
    const pid = isRunning();
    const config = getCurrentConfig();
    const stats = pid !== null ? getFxStats() : null;
    const consumers = pid !== null ? getVirtualCameraConsumers(config.device) : [];
    return { running: pid !== null, pid, config, stats, consumers };
  });

  ipcMain.handle("get-thermal", async (_event: Electron.IpcMainInvokeEvent, serial?: unknown) => {
    const cleanSerial = typeof serial === "string" && serial.trim() ? serial.trim() : undefined;
    return getDeviceThermalInfo(cleanSerial);
  });

  ipcMain.handle("evaluate-thermal-guard", async (_event: Electron.IpcMainInvokeEvent, opts: unknown) => {
    if (typeof opts !== "object" || opts === null) return { thermal: null, decision: { action: "none" } };
    const record = opts as Record<string, unknown>;
    const serial = typeof record.serial === "string" && record.serial.trim() ? record.serial.trim() : undefined;
    const thermal = await getDeviceThermalInfo(serial);
    const stats = getFxStats();
    const targetFps = typeof record.targetFps === "number" && Number.isFinite(record.targetFps) ? record.targetFps : 30;
    const actualFps =
      stats && typeof stats.fps === "number"
        ? stats.fps
        : typeof record.actualFps === "number" && Number.isFinite(record.actualFps)
          ? record.actualFps
          : null;
    const droppedFrames =
      stats && typeof stats.dropped === "number"
        ? stats.dropped
        : typeof record.droppedFrames === "number" && Number.isFinite(record.droppedFrames)
          ? record.droppedFrames
          : null;
    const currentResolution = typeof record.currentResolution === "string" ? record.currentResolution : "1920x1080";
    const availableResolutions = Array.isArray(record.availableResolutions)
      ? record.availableResolutions.filter((r): r is string => typeof r === "string")
      : [];
    const availableFps = Array.isArray(record.availableFps)
      ? record.availableFps.filter((f): f is string => typeof f === "string")
      : [];
    const currentQuality = (typeof record.currentQuality === "string" ? record.currentQuality : "high") as VideoQuality;
    const turnScreenOff = Boolean(record.turnScreenOff);
    const decision = evaluateThermalGuard(thermalGuardState, {
      temperatureC: thermal.temperatureC,
      thermalStatus: thermal.thermalStatus,
      actualFps,
      targetFps,
      droppedFrames,
      currentResolution,
      availableResolutions,
      availableFps,
      currentQuality,
      turnScreenOff,
      nowMs: Date.now(),
    });
    return { thermal, decision };
  });

  ipcMain.handle("reset-thermal-guard", () => {
    thermalGuardState = createThermalGuardState();
    return true;
  });

  let savedWindowBounds: Electron.Rectangle | null = null;
  ipcMain.handle("set-mini-mode", (_event: Electron.IpcMainInvokeEvent, enabled: unknown) => {
    if (!mainWindow) return false;
    const on = Boolean(enabled);
    if (on) {
      savedWindowBounds = mainWindow.getBounds();
      mainWindow.setMinimumSize(360, 260);
      mainWindow.setSize(420, 310);
      mainWindow.setAlwaysOnTop(true);
    } else {
      mainWindow.setAlwaysOnTop(false);
      mainWindow.setMinimumSize(900, 600);
      if (savedWindowBounds) {
        mainWindow.setBounds(savedWindowBounds);
      } else {
        mainWindow.setSize(1100, 750);
      }
    }
    return true;
  });

  ipcMain.handle("set-theme", (_event: Electron.IpcMainInvokeEvent, theme: unknown) => {
    const next: AppTheme = theme === "light" ? "light" : "dark";
    applyAppIcon(next);
    return true;
  });

  ipcMain.handle("set-power-mode", (_event: Electron.IpcMainInvokeEvent, opts: unknown) => {
    if (typeof opts !== "object" || opts === null) return false;
    const stayAwake = "stayAwake" in opts && typeof opts.stayAwake === "boolean" ? opts.stayAwake : undefined;
    const turnScreenOff = "turnScreenOff" in opts && typeof opts.turnScreenOff === "boolean" ? opts.turnScreenOff : undefined;
    return setLivePowerMode({ stayAwake, turnScreenOff });
  });

  ipcMain.handle("save-snapshot", (_event: Electron.IpcMainInvokeEvent, dataUrl: unknown) => {
    if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/png;base64,")) {
      return { success: false, error: "Invalid snapshot image data" };
    }
    const base64 = dataUrl.slice("data:image/png;base64,".length);
    if (!base64 || base64.length > 44 * 1024 * 1024) {
      return { success: false, error: "Snapshot image too large" };
    }
    try {
      const picturesDir = app.getPath("pictures") || app.getPath("downloads");
      const outDir = join(picturesDir, "Camio");
      mkdirSync(outDir, { recursive: true });
      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, "0");
      const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
      const fileName = `Camio_${stamp}.png`;
      const filePath = join(outDir, fileName);
      const pngBuffer = Buffer.from(base64, "base64");
      if (pngBuffer.length === 0) {
        return { success: false, error: "Empty snapshot image data" };
      }
      writeFileSync(filePath, pngBuffer);
      return { success: true, filePath, fileName };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : "Failed to save snapshot" };
    }
  });

  ipcMain.handle("save-recording", async (_event: Electron.IpcMainInvokeEvent, data: unknown, ext: unknown, options?: unknown) => {
    if (!(data instanceof Uint8Array) || data.byteLength === 0) {
      return { success: false, error: "Invalid recording data" };
    }
    const safeExt = ext === "mp4" ? "mp4" : (ext === "mkv" ? "mkv" : "webm");
    const optsObj = (options && typeof options === "object") ? options as Record<string, unknown> : {};
    const rawBitrate = typeof optsObj.bitrate === "number" && Number.isFinite(optsObj.bitrate)
      ? Math.min(50_000_000, Math.max(1_000_000, optsObj.bitrate))
      : 8_000_000;
    const bitrateK = Math.round(rawBitrate / 1000);

    try {
      const videosDir = app.getPath("videos") || app.getPath("downloads");
      const outDir = join(videosDir, "Camio");
      mkdirSync(outDir, { recursive: true });
      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, "0");
      const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
      const fileName = `Camio_${stamp}.${safeExt}`;
      const filePath = join(outDir, fileName);

      if (safeExt === "webm") {
        writeFileSync(filePath, Buffer.from(data));
        return { success: true, path: filePath, fileName };
      }

      const execFileAsync = promisify(execFile);
      const tmpWebm = join(tmpdir(), `camio-rec-${Date.now()}.webm`);
      writeFileSync(tmpWebm, Buffer.from(data));
      try {
        const ffArgs = safeExt === "mkv"
          ? ["-y", "-i", tmpWebm, "-c", "copy", filePath]
          : ["-y", "-i", tmpWebm, "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-b:v", `${bitrateK}k`, "-movflags", "+faststart", filePath];
        await execFileAsync("ffmpeg", ffArgs, { timeout: 120000, windowsHide: true });
        return { success: true, path: filePath, fileName };
      } catch (ffErr) {
        const code = (ffErr as NodeJS.ErrnoException)?.code;
        if (code === "ENOENT") {
          return { success: false, error: `ffmpeg is required to save ${safeExt.toUpperCase()} recordings. Install ffmpeg or select WebM.` };
        }
        return { success: false, error: ffErr instanceof Error ? ffErr.message : `Failed to convert recording to ${safeExt.toUpperCase()}` };
      } finally {
        try { unlinkSync(tmpWebm); } catch {}
      }
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : "Failed to save recording" };
    }
  });

  ipcMain.handle("get-runtime-info", () => getRuntimeInfoAsync());

  ipcMain.handle("start-stream", async (_event: Electron.IpcMainInvokeEvent, options: unknown) => {
    if (!isStartStreamOptions(options)) return { success: false, error: "Invalid stream options" };
    thermalGuardState = createThermalGuardState();
    const res = await startStream(options);
    updateTrayMenu();
    return res;
  });

  ipcMain.handle("restart-stream", async (_event: Electron.IpcMainInvokeEvent, options: unknown) => {
    if (!isStartStreamOptions(options)) return { success: false, error: "Invalid stream options" };
    const res = await restartStream(options);
    updateTrayMenu();
    return res;
  });

  ipcMain.handle("update-effects", (_event: Electron.IpcMainInvokeEvent, effects: unknown) => {
    if (!isLiveEffectsOptions(effects)) return { success: false, mode: "inactive", error: "Invalid effect options" };
    return updateLiveEffects(effects);
  });

  ipcMain.handle("get-camera-controls", () => {
    return sendCameraControl("CAPS");
  });

  ipcMain.handle("set-camera-control", (_event: Electron.IpcMainInvokeEvent, cmd: string, arg?: string) => {
    return sendCameraControl(cmd, arg);
  });

  ipcMain.handle("stop-stream", () => {
    thermalGuardState = createThermalGuardState();
    const res = stopStream();
    updateTrayMenu();
    return res;
  });

  ipcMain.handle("adb-connect", (_event: Electron.IpcMainInvokeEvent, ip: string, port: string) => {
    suppressAutoConnect = false;
    return adbConnect(ip, port);
  });

  ipcMain.handle("adb-connect-detailed", (_event: Electron.IpcMainInvokeEvent, ip: string, port: string) => {
    suppressAutoConnect = false;
    return adbConnectDetailed(ip, port);
  });

  ipcMain.handle("get-last-connection", () => {
    return getLastConnection();
  });

  ipcMain.handle("clear-last-connection", () => {
    clearLastConnection();
    return true;
  });

  ipcMain.handle("adb-pair", (_event: Electron.IpcMainInvokeEvent, ip: string, port: string, code: string) => {
    suppressAutoConnect = false;
    return adbPair(ip, port, code);
  });

  ipcMain.handle("start-qr-pairing", () => {
    suppressAutoConnect = false;
    return startQrPairing();
  });

  ipcMain.handle("get-qr-pairing-status", () => {
    return getQrPairingStatus();
  });

  ipcMain.handle("cancel-qr-pairing", () => {
    return cancelQrPairing();
  });

  ipcMain.handle("adb-disconnect", () => {
    suppressAutoConnect = true;
    adbDisconnect();
    return true;
  });

  ipcMain.handle("adb-kill-server", () => {
    suppressAutoConnect = true;
    adbKillServer();
    return true;
  });

  ipcMain.handle("get-wireless-latency", async (_event: Electron.IpcMainInvokeEvent, serial?: unknown) => {
    if (typeof serial !== "string" || !serial.trim() || serial.length > 256) {
      return { latencyMs: null, method: "unavailable", error: "Invalid device serial" };
    }
    return measureWirelessLatency(serial);
  });

  ipcMain.handle("start-fx-preview", () => {
    return startFxPreviewClient();
  });

  ipcMain.handle("stop-fx-preview", () => {
    stopFxPreviewClient();
    return true;
  });
}

let fxPreviewSocket: Socket | null = null;

function stopFxPreviewClient(): void {
  if (fxPreviewSocket) {
    fxPreviewSocket.destroy();
    fxPreviewSocket = null;
  }
}

function startFxPreviewClient(): Promise<boolean> {
  stopFxPreviewClient();
  const sockPath = getFxPreviewSocketPath();
  if (!existsSync(sockPath)) return Promise.resolve(false);

  return new Promise((resolve) => {
    let settled = false;
    let buf: Buffer = Buffer.alloc(0);
    const socket = createConnection(sockPath);
    fxPreviewSocket = socket;

    const finishConnect = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(connectTimer);
      resolve(ok);
    };

    const connectTimer = setTimeout(() => {
      if (!settled) {
        if (fxPreviewSocket === socket) {
          stopFxPreviewClient();
        }
        finishConnect(false);
      }
    }, 1500);

    socket.once("connect", () => {
      finishConnect(true);
    });

    socket.on("data", (chunk) => {
      const data = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      buf = buf.length === 0 ? data : Buffer.concat([buf, data]);
      while (buf.length >= 8) {
        const width = buf.readUInt32LE(0);
        const height = buf.readUInt32LE(4);
        if (width < 16 || width > 4096 || height < 16 || height > 4096) {
          stopFxPreviewClient();
          return;
        }
        const frameBytes = width * height * 4;
        if (buf.length < 8 + frameBytes) break;
        const rgba = buf.subarray(8, 8 + frameBytes);
        buf = buf.subarray(8 + frameBytes);
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send("fx-preview-frame", {
            width,
            height,
            data: new Uint8Array(rgba),
          });
        }
      }
    });

    socket.on("error", () => {
      if (fxPreviewSocket === socket) {
        fxPreviewSocket = null;
      }
      finishConnect(false);
    });

    socket.on("close", () => {
      if (fxPreviewSocket === socket) {
        fxPreviewSocket = null;
      }
      finishConnect(false);
    });
  });
}

// App lifecycle
app.setName("Camio");
const setDesktopName = Reflect.get(app, "setDesktopName");
if (process.platform === "linux" && typeof setDesktopName === "function") {
  setDesktopName.call(app, "camio.desktop");
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    showMainWindow();
  });

  app.whenReady().then(() => {
    suppressAutoConnect = false;
    const dockIcon = getAppIcon();
    if (dockIcon && app.dock) {
      app.dock.setIcon(dockIcon);
    }
    setupIPC();
    createWindow();
    const startBackgroundServices = () => {
      if (!tray) createTray();
      if (!stopDeviceWatcher) {
        stopDeviceWatcher = watchAdbDevices((devices) => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send("devices-changed", devices);
          }
        });
      }
    };
    if (mainWindow) {
      mainWindow.once("ready-to-show", startBackgroundServices);
    } else {
      startBackgroundServices();
    }

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      } else {
        showMainWindow();
      }
    });
  });
}

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", () => {
  isQuitting = true;
  if (stopDeviceWatcher) {
    stopDeviceWatcher();
    stopDeviceWatcher = null;
  }
  stopFxPreviewClient();
  cancelQrPairing();
  stopStream();
  adbDisconnect();
});

process.on("uncaughtException", (err) => {
  console.error("[Camio] Uncaught exception:", err);
});

process.on("unhandledRejection", (reason) => {
  console.error("[Camio] Unhandled rejection:", reason);
});
