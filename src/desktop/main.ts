import { app, BrowserWindow, ipcMain, Menu, Tray, nativeImage } from "electron";
import { existsSync } from "fs";
import { createConnection, Socket } from "net";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import {
  getDevices,
  getCameraSizes,
  startStream,
  restartStream,
  updateLiveEffects,
  sendCameraControl,
  stopStream,
  isRunning,
  getCurrentConfig,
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
  getRuntimeInfo,
  measureWirelessLatency,
  getFxPreviewSocketPath,
  isLiveEffectsOptions,
  isStartStreamOptions,
  watchAdbDevices,
} from "../utils.js";

// ESM polyfill for __dirname
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let suppressAutoConnect = false;
let stopDeviceWatcher: (() => void) | null = null;

const isDev = process.env.NODE_ENV === "development";

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1100,
    height: 750,
    minWidth: 900,
    minHeight: 600,
    title: "PopDroidCam",
    backgroundColor: "#09090b",
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: join(__dirname, "preload.cjs"),
    },
  });

  // Load the HTML file
  const htmlPath = join(__dirname, "renderer/index.html");
  if (isDev) {
    mainWindow.loadFile(htmlPath);
    mainWindow.webContents.openDevTools();
  } else {
    mainWindow.loadFile(htmlPath);
  }

  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  // Hide menu bar on Linux
  mainWindow.setMenuBarVisibility(false);
}

function createTray() {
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
  const icon = nativeImage.createFromBitmap(bitmap, { width: size, height: size, scaleFactor: 1 });
  tray = new Tray(icon);
  
  const contextMenu = Menu.buildFromTemplate([
    { 
      label: "Open PopDroidCam", 
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        } else {
          createWindow();
        }
      }
    },
    { type: "separator" },
    { 
      label: "Start Camera", 
      click: () => {
        // Quick start with defaults
        const devices = getDevices();
        if (devices.length > 0) {
          const cameras = getCameraSizes(devices[0].serial);
          const camIds = Object.keys(cameras);
          if (camIds.length > 0) {
            void startStream({
              cameraId: camIds[0],
              resolution: "1920x1080",
              fps: "30",
              serial: devices[0].serial,
            });
          }
        }
      }
    },
    { 
      label: "Stop Camera", 
      click: () => stopStream()
    },
    { type: "separator" },
    { 
      label: "Quit", 
      click: () => {
        stopStream();
        app.quit();
      }
    }
  ]);

  tray.setToolTip("PopDroidCam");
  tray.setContextMenu(contextMenu);
  
  tray.on("click", () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    } else {
      createWindow();
    }
  });
}

// IPC Handlers - expose utils to renderer
function setupIPC() {
  ipcMain.handle("get-devices", async () => {
    if (!suppressAutoConnect) {
      await autoConnectWirelessDevicesAsync();
    }
    return getDevices();
  });

  ipcMain.handle("get-cameras", (_event: Electron.IpcMainInvokeEvent, serial?: string) => {
    return getCameraSizes(serial);
  });

  ipcMain.handle("get-status", () => {
    const pid = isRunning();
    const config = getCurrentConfig();
    return { running: pid !== null, pid, config };
  });

  ipcMain.handle("get-runtime-info", () => getRuntimeInfo());

  ipcMain.handle("start-stream", (_event: Electron.IpcMainInvokeEvent, options: unknown) => {
    if (!isStartStreamOptions(options)) return { success: false, error: "Invalid stream options" };
    return startStream(options);
  });

  ipcMain.handle("restart-stream", (_event: Electron.IpcMainInvokeEvent, options: unknown) => {
    if (!isStartStreamOptions(options)) return { success: false, error: "Invalid stream options" };
    return restartStream(options);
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
    return stopStream();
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
let fxPreviewTimer: NodeJS.Timeout | null = null;

function stopFxPreviewClient(): void {
  if (fxPreviewTimer) {
    clearTimeout(fxPreviewTimer);
    fxPreviewTimer = null;
  }
  if (fxPreviewSocket) {
    fxPreviewSocket.destroy();
    fxPreviewSocket = null;
  }
}

function startFxPreviewClient(): boolean {
  stopFxPreviewClient();
  const sockPath = getFxPreviewSocketPath();
  if (!existsSync(sockPath)) return false;

  let buf: Buffer = Buffer.alloc(0);
  const socket = createConnection(sockPath);
  fxPreviewSocket = socket;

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
  });

  socket.on("close", () => {
    if (fxPreviewSocket === socket) {
      fxPreviewSocket = null;
    }
  });

  return true;
}

// App lifecycle
app.whenReady().then(() => {
  suppressAutoConnect = false;
  setupIPC();
  createWindow();
  createTray();
  stopDeviceWatcher = watchAdbDevices((devices) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("devices-changed", devices);
    }
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", () => {
  if (stopDeviceWatcher) {
    stopDeviceWatcher();
    stopDeviceWatcher = null;
  }
  stopFxPreviewClient();
  cancelQrPairing();
  stopStream();
  adbDisconnect();
});
