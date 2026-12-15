import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("electronAPI", {
  getDevices: () => ipcRenderer.invoke("get-devices"),
  getCameras: (serial?: string) => ipcRenderer.invoke("get-cameras", serial),
  
  getStatus: () => ipcRenderer.invoke("get-status"),
  getRuntimeInfo: () => ipcRenderer.invoke("get-runtime-info"),
  startStream: (options: {
    cameraId: string;
    resolution: string;
    fps: string;
    serial?: string;
    rotation?: string;
    quality?: string;
    mirror?: string;
    zoom?: string;
    brightness?: number;
    contrast?: number;
    saturation?: number;
    toneBoost?: number;
  }) => ipcRenderer.invoke("start-stream", options),
  restartStream: (options: {
    cameraId: string;
    resolution: string;
    fps: string;
    serial?: string;
    rotation?: string;
    quality?: string;
    mirror?: string;
    zoom?: string;
    brightness?: number;
    contrast?: number;
    saturation?: number;
    toneBoost?: number;
  }) => ipcRenderer.invoke("restart-stream", options),
  updateLiveEffects: (effects: {
    rotation?: string;
    mirror?: string;
    zoom?: string;
    brightness?: number;
    contrast?: number;
    saturation?: number;
    toneBoost?: number;
  }) => ipcRenderer.invoke("update-effects", effects),
  getCameraControls: () => ipcRenderer.invoke("get-camera-controls"),
  setCameraControl: (cmd: string, arg?: string) => ipcRenderer.invoke("set-camera-control", cmd, arg),
  stopStream: () => ipcRenderer.invoke("stop-stream"),
  
  adbConnect: (ip: string, port: string) => ipcRenderer.invoke("adb-connect", ip, port),
  adbPair: (ip: string, port: string, code: string) => ipcRenderer.invoke("adb-pair", ip, port, code),
  adbDisconnect: () => ipcRenderer.invoke("adb-disconnect"),
  adbKillServer: () => ipcRenderer.invoke("adb-kill-server"),
});

declare global {
  interface Window {
    electronAPI: {
      getDevices: () => Promise<Array<{ serial: string; state: string; type: "WiFi" | "USB"; model?: string }>>;
      getCameras: (serial?: string) => Promise<Record<string, { facing: string; fps: string[]; resolutions: string[] }>>;
      getStatus: () => Promise<{ running: boolean; pid: number | null; config: Record<string, string> }>;
      getRuntimeInfo: () => Promise<{
        platform: NodeJS.Platform;
        output: "obs" | "v4l2";
        captureTitle?: string;
        obsInstalled?: boolean;
        stateDirectory: string;
        dependencies: {
          adb: { available: boolean; executable: string };
          scrcpy: { available: boolean; executable: string };
        };
      }>;
      startStream: (options: {
        cameraId: string;
        resolution: string;
        fps: string;
        serial?: string;
        rotation?: "0" | "90" | "180" | "270";
        quality?: "low" | "medium" | "high" | "ultra";
        mirror?: "off" | "on";
        zoom?: string;
        brightness?: number;
        contrast?: number;
        saturation?: number;
        toneBoost?: number;
      }) => Promise<{ success: boolean; pid?: number; error?: string }>;
      restartStream: (options: {
        cameraId: string;
        resolution: string;
        fps: string;
        serial?: string;
        rotation?: "0" | "90" | "180" | "270";
        quality?: "low" | "medium" | "high" | "ultra";
        mirror?: "off" | "on";
        zoom?: string;
        brightness?: number;
        contrast?: number;
        saturation?: number;
        toneBoost?: number;
      }) => Promise<{ success: boolean; pid?: number; error?: string }>;
      updateLiveEffects: (effects: {
        rotation?: "0" | "90" | "180" | "270";
        mirror?: "off" | "on";
        zoom?: string;
        brightness?: number;
        contrast?: number;
        saturation?: number;
        toneBoost?: number;
      }) => Promise<{ success: boolean; mode: "realtime" | "inactive"; error?: string }>;
      getCameraControls: () => Promise<Record<string, unknown>>;
      setCameraControl: (cmd: string, arg?: string) => Promise<Record<string, unknown>>;
      stopStream: () => Promise<boolean>;
      adbConnect: (ip: string, port: string) => Promise<boolean>;
      adbPair: (ip: string, port: string, code: string) => Promise<boolean>;
      adbDisconnect: () => Promise<boolean>;
      adbKillServer: () => Promise<boolean>;
    };
  }
}
