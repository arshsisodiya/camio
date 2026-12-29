import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("electronAPI", {
  getDevices: () => ipcRenderer.invoke("get-devices"),
  getCameras: (serial?: string) => ipcRenderer.invoke("get-cameras", serial),
  
  getStatus: () => ipcRenderer.invoke("get-status"),
  getThermal: (serial?: string) => ipcRenderer.invoke("get-thermal", serial),
  evaluateThermalGuard: (opts: {
    serial?: string;
    targetFps: number;
    actualFps?: number | null;
    droppedFrames?: number | null;
    currentResolution: string;
    availableResolutions: string[];
    availableFps: string[];
    currentQuality: string;
    turnScreenOff: boolean;
  }) => ipcRenderer.invoke("evaluate-thermal-guard", opts),
  resetThermalGuard: () => ipcRenderer.invoke("reset-thermal-guard"),
  getRuntimeInfo: () => ipcRenderer.invoke("get-runtime-info"),
  startStream: (options: {
    cameraId: string;
    resolution: string;
    fps: string;
    captureFps?: string;
    highSpeed?: boolean;
    serial?: string;
    rotation?: string;
    quality?: string;
    mirror?: string;
    zoom?: string;
    panX?: number;
    panY?: number;
    brightness?: number;
    contrast?: number;
    saturation?: number;
    toneBoost?: number;
    temperature?: number;
    tint?: number;
    gamma?: number;
    sharpness?: number;
    lut?: string;
    lutStrength?: number;
    privacy?: boolean;
    bokeh?: number;
    spotlight?: number;
    faceX?: number;
    faceY?: number;
    overlayMode?: string;
    overlayText?: string;
    aspectRatio?: string;
    stayAwake?: boolean;
    turnScreenOff?: boolean;
  }) => ipcRenderer.invoke("start-stream", options),
  restartStream: (options: {
    cameraId: string;
    resolution: string;
    fps: string;
    captureFps?: string;
    highSpeed?: boolean;
    serial?: string;
    rotation?: string;
    quality?: string;
    mirror?: string;
    zoom?: string;
    panX?: number;
    panY?: number;
    brightness?: number;
    contrast?: number;
    saturation?: number;
    toneBoost?: number;
    temperature?: number;
    tint?: number;
    gamma?: number;
    sharpness?: number;
    lut?: string;
    lutStrength?: number;
    privacy?: boolean;
    bokeh?: number;
    spotlight?: number;
    faceX?: number;
    faceY?: number;
    overlayMode?: string;
    overlayText?: string;
    aspectRatio?: string;
    stayAwake?: boolean;
    turnScreenOff?: boolean;
  }) => ipcRenderer.invoke("restart-stream", options),
  setPowerMode: (opts: { stayAwake?: boolean; turnScreenOff?: boolean }) => ipcRenderer.invoke("set-power-mode", opts),
  saveSnapshot: (dataUrl: string) => ipcRenderer.invoke("save-snapshot", dataUrl),
  saveRecording: (data: Uint8Array, ext?: string, options?: { bitrate?: number }) => ipcRenderer.invoke("save-recording", data, ext, options),
  setMiniMode: (enabled: boolean) => ipcRenderer.invoke("set-mini-mode", enabled),
  setTheme: (theme: "dark" | "light") => ipcRenderer.invoke("set-theme", theme),
  updateLiveEffects: (effects: {
    rotation?: string;
    mirror?: string;
    zoom?: string;
    panX?: number;
    panY?: number;
    brightness?: number;
    contrast?: number;
    saturation?: number;
    toneBoost?: number;
    temperature?: number;
    tint?: number;
    gamma?: number;
    sharpness?: number;
    lut?: string;
    lutStrength?: number;
    privacy?: boolean;
    bokeh?: number;
    spotlight?: number;
    faceX?: number;
    faceY?: number;
    overlayMode?: string;
    overlayText?: string;
    aspectRatio?: string;
  }) => ipcRenderer.invoke("update-effects", effects),
  getCameraControls: () => ipcRenderer.invoke("get-camera-controls"),
  setCameraControl: (cmd: string, arg?: string) => ipcRenderer.invoke("set-camera-control", cmd, arg),
  stopStream: () => ipcRenderer.invoke("stop-stream"),
  
  adbConnect: (ip: string, port: string) => ipcRenderer.invoke("adb-connect", ip, port),
  adbConnectDetailed: (ip: string, port: string) => ipcRenderer.invoke("adb-connect-detailed", ip, port),
  getLastConnection: () => ipcRenderer.invoke("get-last-connection"),
  clearLastConnection: () => ipcRenderer.invoke("clear-last-connection"),
  adbPair: (ip: string, port: string, code: string) => ipcRenderer.invoke("adb-pair", ip, port, code),
  startQrPairing: () => ipcRenderer.invoke("start-qr-pairing"),
  getQrPairingStatus: () => ipcRenderer.invoke("get-qr-pairing-status"),
  cancelQrPairing: () => ipcRenderer.invoke("cancel-qr-pairing"),
  adbDisconnect: () => ipcRenderer.invoke("adb-disconnect"),
  adbKillServer: () => ipcRenderer.invoke("adb-kill-server"),
  getWirelessLatency: (serial: string) => ipcRenderer.invoke("get-wireless-latency", serial),
  startFxPreview: () => ipcRenderer.invoke("start-fx-preview"),
  stopFxPreview: () => ipcRenderer.invoke("stop-fx-preview"),
  onFxPreviewFrame: (callback: (frame: { width: number; height: number; data: Uint8Array }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, frame: { width: number; height: number; data: Uint8Array }) => callback(frame);
    ipcRenderer.on("fx-preview-frame", listener);
    return () => ipcRenderer.removeListener("fx-preview-frame", listener);
  },
  onDevicesChanged: (callback: (devices: Array<{ serial: string; state: string; type: "WiFi" | "USB"; model?: string; battery?: number; charging?: boolean }>) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, devices: Array<{ serial: string; state: string; type: "WiFi" | "USB"; model?: string; battery?: number; charging?: boolean }>) => callback(devices);
    ipcRenderer.on("devices-changed", listener);
    return () => ipcRenderer.removeListener("devices-changed", listener);
  },
});

declare global {
  interface Window {
    electronAPI: {
      getDevices: () => Promise<Array<{ serial: string; state: string; type: "WiFi" | "USB"; model?: string }>>;
      getCameras: (serial?: string) => Promise<Record<string, {
        facing: string;
        fps: string[];
        resolutions: string[];
        highSpeedFps?: Record<string, string[]>;
        label?: string;
        sensorSize?: string;
        focalMm?: number;
        eq35Mm?: number;
        minFocus?: number;
        logical?: string[];
      }>>;
      getStatus: () => Promise<{ running: boolean; pid: number | null; config: Record<string, string>; stats?: { fps: number; dropped: number } | null }>;
      getThermal: (serial?: string) => Promise<{
        temperatureC: number | null;
        thermalStatus: number | null;
        level: "normal" | "warm" | "hot" | "critical";
        throttlingLabel: string;
        updatedAt: number;
      }>;
      evaluateThermalGuard: (opts: {
        serial?: string;
        targetFps: number;
        actualFps?: number | null;
        droppedFrames?: number | null;
        currentResolution: string;
        availableResolutions: string[];
        availableFps: string[];
        currentQuality: string;
        turnScreenOff: boolean;
      }) => Promise<{
        thermal: {
          temperatureC: number | null;
          thermalStatus: number | null;
          level: "normal" | "warm" | "hot" | "critical";
          throttlingLabel: string;
          updatedAt: number;
        } | null;
        decision:
          | { action: "none" }
          | { action: "screen-off"; tier: 1; reason: string }
          | {
              action: "restart";
              tier: 2 | 3;
              resolution: string;
              fps: string;
              quality: string;
              turnScreenOff: boolean;
              reason: string;
            };
      }>;
      resetThermalGuard: () => Promise<boolean>;
      setPowerMode: (opts: { stayAwake?: boolean; turnScreenOff?: boolean }) => Promise<boolean>;
      saveSnapshot: (dataUrl: string) => Promise<{ success: boolean; filePath?: string; fileName?: string; error?: string }>;
      getRuntimeInfo: () => Promise<{
        platform: NodeJS.Platform;
        output: "obs" | "v4l2";
        fxPreview?: boolean;
        captureTitle?: string;
        obsInstalled?: boolean;
        stateDirectory: string;
        dependencies: {
          adb: { available: boolean; executable: string };
          scrcpy: { available: boolean; executable: string };
        };
      }>;
      startFxPreview: () => Promise<boolean>;
      stopFxPreview: () => Promise<boolean>;
      onFxPreviewFrame: (callback: (frame: { width: number; height: number; data: Uint8Array }) => void) => () => void;
      onDevicesChanged: (callback: (devices: Array<{ serial: string; state: string; type: "WiFi" | "USB"; model?: string; battery?: number; charging?: boolean }>) => void) => () => void;
      startStream: (options: {
        cameraId: string;
        resolution: string;
        fps: string;
        captureFps?: string;
        highSpeed?: boolean;
        serial?: string;
        rotation?: "0" | "90" | "180" | "270";
        quality?: "low" | "medium" | "high" | "ultra" | "max";
        mirror?: "off" | "on";
        zoom?: string;
        panX?: number;
        panY?: number;
        brightness?: number;
        contrast?: number;
        saturation?: number;
        toneBoost?: number;
        temperature?: number;
        tint?: number;
        gamma?: number;
        sharpness?: number;
        lut?: string;
        lutStrength?: number;
        privacy?: boolean;
        bokeh?: number;
        spotlight?: number;
        faceX?: number;
        faceY?: number;
        overlayMode?: string;
        overlayText?: string;
        stayAwake?: boolean;
        turnScreenOff?: boolean;
      }) => Promise<{ success: boolean; pid?: number; error?: string }>;
      restartStream: (options: {
        cameraId: string;
        resolution: string;
        fps: string;
        captureFps?: string;
        highSpeed?: boolean;
        serial?: string;
        rotation?: "0" | "90" | "180" | "270";
        quality?: "low" | "medium" | "high" | "ultra" | "max";
        mirror?: "off" | "on";
        zoom?: string;
        panX?: number;
        panY?: number;
        brightness?: number;
        contrast?: number;
        saturation?: number;
        toneBoost?: number;
        temperature?: number;
        tint?: number;
        gamma?: number;
        sharpness?: number;
        lut?: string;
        lutStrength?: number;
        privacy?: boolean;
        bokeh?: number;
        spotlight?: number;
        faceX?: number;
        faceY?: number;
        overlayMode?: string;
        overlayText?: string;
        stayAwake?: boolean;
        turnScreenOff?: boolean;
      }) => Promise<{ success: boolean; pid?: number; error?: string }>;
      saveRecording: (data: Uint8Array, ext?: string, options?: { bitrate?: number }) => Promise<{ success: boolean; path?: string; fileName?: string; error?: string }>;
      updateLiveEffects: (effects: {
        rotation?: "0" | "90" | "180" | "270";
        mirror?: "off" | "on";
        zoom?: string;
        panX?: number;
        panY?: number;
        brightness?: number;
        contrast?: number;
        saturation?: number;
        toneBoost?: number;
        temperature?: number;
        tint?: number;
        gamma?: number;
        sharpness?: number;
        lut?: string;
        lutStrength?: number;
        privacy?: boolean;
        bokeh?: number;
        spotlight?: number;
        faceX?: number;
        faceY?: number;
        overlayMode?: string;
        overlayText?: string;
        aspectRatio?: string;
      }) => Promise<{ success: boolean; mode: "realtime" | "inactive"; error?: string }>;
      setMiniMode: (enabled: boolean) => Promise<boolean>;
      setTheme: (theme: "dark" | "light") => Promise<boolean>;
      getCameraControls: () => Promise<Record<string, unknown>>;
      setCameraControl: (cmd: string, arg?: string) => Promise<Record<string, unknown>>;
      stopStream: () => Promise<boolean>;
      adbConnect: (ip: string, port: string) => Promise<boolean>;
      adbConnectDetailed: (ip: string, port: string) => Promise<{ success: boolean; ip: string; port: string; error?: string }>;
      getLastConnection: () => Promise<{ ip: string; port: string; model?: string; updatedAt?: string } | null>;
      clearLastConnection: () => Promise<boolean>;
      adbPair: (ip: string, port: string, code: string) => Promise<boolean>;
      startQrPairing: () => Promise<{
        sessionId: string | null;
        phase: "idle" | "waiting" | "pairing" | "paired" | "connected" | "error" | "cancelled";
        qrDataUrl?: string;
        payload?: string;
        message: string;
        deviceIp?: string;
        connectedSerial?: string;
      }>;
      getQrPairingStatus: () => Promise<{
        sessionId: string | null;
        phase: "idle" | "waiting" | "pairing" | "paired" | "connected" | "error" | "cancelled";
        qrDataUrl?: string;
        payload?: string;
        message: string;
        deviceIp?: string;
        connectedSerial?: string;
      }>;
      cancelQrPairing: () => Promise<{
        sessionId: string | null;
        phase: "idle" | "waiting" | "pairing" | "paired" | "connected" | "error" | "cancelled";
        message: string;
      }>;
      adbDisconnect: () => Promise<boolean>;
      adbKillServer: () => Promise<boolean>;
      getWirelessLatency: (serial: string) => Promise<{ latencyMs: number | null; method: "tcp" | "adb" | "unavailable"; error?: string }>;
    };
  }
}
