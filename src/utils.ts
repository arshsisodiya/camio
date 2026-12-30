import { execFile, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes, randomInt } from "node:crypto";
import { createSocket, type Socket } from "node:dgram";
import { createConnection } from "node:net";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, networkInterfaces } from "node:os";
import { dirname, join, posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import QRCode from "qrcode";

export const PREFERRED_RESOLUTIONS = ["1920x1080", "1280x720", "1920x1440", "2560x1440", "3840x2160"];
export const WINDOWS_CAPTURE_TITLE = "Camio Camera";

export type Rotation = "0" | "90" | "180" | "270";
export const ROTATION_OPTIONS: Rotation[] = ["0", "90", "180", "270"];

export type Mirror = "off" | "on";
export const MIRROR_OPTIONS: Mirror[] = ["off", "on"];

export type ZoomLevel = "1x" | "1.5x" | "2x" | "3x" | "4x";
export const ZOOM_OPTIONS: ZoomLevel[] = ["1x", "1.5x", "2x", "3x", "4x"];
export const ZOOM_FACTORS: Record<ZoomLevel, number> = {
  "1x": 1,
  "1.5x": 1.5,
  "2x": 2,
  "3x": 3,
  "4x": 4,
};

export type VideoQuality = "low" | "medium" | "high" | "ultra" | "max";
export const VIDEO_QUALITY_OPTIONS: VideoQuality[] = ["low", "medium", "high", "ultra", "max"];
export const VIDEO_QUALITY_BITRATES: Record<VideoQuality, string> = {
  low: "4M",
  medium: "8M",
  high: "16M",
  ultra: "32M",
  max: "50M",
};

export type ThermalLevel = "normal" | "warm" | "hot" | "critical";

export interface DeviceThermalInfo {
  temperatureC: number | null;
  thermalStatus: number | null;
  level: ThermalLevel;
  throttlingLabel: string;
  updatedAt: number;
}

export interface Device {
  serial: string;
  state: string;
  type: "WiFi" | "USB";
  model?: string;
  battery?: number;
  charging?: boolean;
  temperatureC?: number;
  thermalLevel?: ThermalLevel;
}

export interface Camera {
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
}

export interface Config {
  [key: string]: string;
}

export interface StatePaths {
  directory: string;
  pid: string;
  config: string;
  log: string;
  lastConnection: string;
}

export interface LastConnection {
  ip: string;
  port: string;
  model?: string;
  updatedAt?: string;
}

export interface AdbConnectResult {
  success: boolean;
  ip: string;
  port: string;
  error?: string;
}

export interface DependencyStatus {
  available: boolean;
  executable: string;
}

export interface RuntimeInfo {
  platform: NodeJS.Platform;
  output: "obs" | "v4l2";
  fxPreview?: boolean;
  captureTitle?: string;
  obsInstalled?: boolean;
  stateDirectory: string;
  dependencies: {
    adb: DependencyStatus;
    scrcpy: DependencyStatus;
  };
}

export type LutPreset = "none" | "teal_orange" | "filmic" | "cool_crisp" | "bw_noir" | "golden";
export type OverlayMode = "none" | "lower_third" | "frame";
export type AspectRatioMode = "16:9" | "4:3" | "1:1" | "9:16";

export interface StartStreamOptions {
  cameraId: string;
  resolution: string;
  fps: string;
  captureFps?: string;
  highSpeed?: boolean;
  serial?: string;
  rotation?: Rotation;
  quality?: VideoQuality;
  mirror?: Mirror;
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
  lut?: LutPreset;
  lutStrength?: number;
  privacy?: boolean;
  bokeh?: number;
  spotlight?: number;
  faceX?: number;
  faceY?: number;
  overlayMode?: OverlayMode;
  overlayText?: string;
  aspectRatio?: AspectRatioMode;
  stayAwake?: boolean;
  turnScreenOff?: boolean;
  videoCodec?: "h264" | "h265";
}

export interface LiveEffectsOptions {
  rotation?: Rotation;
  mirror?: Mirror;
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
  lut?: LutPreset;
  lutStrength?: number;
  privacy?: boolean;
  bokeh?: number;
  spotlight?: number;
  faceX?: number;
  faceY?: number;
  overlayMode?: OverlayMode;
  overlayText?: string;
  aspectRatio?: AspectRatioMode;
}

export interface CameraHardwareCaps {
  ok: boolean;
  error?: string;
  cameraId?: string;
  afModes?: number[];
  minFocusDist?: number;
  aeMin?: number;
  aeMax?: number;
  aeLockAvail?: boolean;
  awbLockAvail?: boolean;
  hdrAvail?: boolean;
  stabAvail?: boolean;
  flashAvail?: boolean;
  afRegionsAvail?: boolean;
  aeRegionsAvail?: boolean;
  zoomMin?: number;
  zoomMax?: number;
  afMode?: number;
  focusLocked?: boolean;
  focusDist?: number;
  ev?: number;
  aeLock?: boolean;
  awbLock?: boolean;
  hdr?: boolean;
  stab?: boolean;
  torch?: boolean;
  zoom?: number;
  meteringX?: number;
  meteringY?: number;
}

export type StartStreamResult =
  | { success: true; pid: number }
  | { success: false; error: string };

export type ScrcpyCommandResult =
  | { success: true; args: string[]; output: "obs" | "v4l2"; outputDevice: string }
  | { success: false; error: string };

type Environment = NodeJS.ProcessEnv;
type PathExists = (path: string) => boolean;

let activeProcess: ChildProcess | null = null;
let streamStarting = false;
let stopRequested = false;

export function getStatePaths(
  platform: NodeJS.Platform = process.platform,
  environment: Environment = process.env,
  home: string = homedir(),
): StatePaths {
  const paths = platform === "win32" ? win32 : posix;
  const localAppData = environment.LOCALAPPDATA?.trim();
  const directory = platform === "win32"
    ? paths.join(localAppData || paths.join(home, "AppData", "Local"), "Camio")
    : paths.join(home, ".local", "state", "camio");

  return {
    directory,
    pid: paths.join(directory, "pid"),
    config: paths.join(directory, "config"),
    log: paths.join(directory, "scrcpy.log"),
    lastConnection: paths.join(directory, "last-connection.json"),
  };
}

function isValidPort(port: string): boolean {
  if (!/^\d{1,5}$/.test(port)) return false;
  const num = Number.parseInt(port, 10);
  return num >= 1 && num <= 65535;
}

export function getLastConnection(statePaths: StatePaths = getStatePaths()): LastConnection | null {
  try {
    if (!existsSync(statePaths.lastConnection)) return null;
    const raw = JSON.parse(readFileSync(statePaths.lastConnection, "utf-8")) as Partial<LastConnection>;
    const ip = typeof raw.ip === "string" ? raw.ip.trim() : "";
    const port = typeof raw.port === "string" ? raw.port.trim() : "";
    if (!ip || !isValidPort(port)) return null;
    return {
      ip,
      port,
      ...(typeof raw.model === "string" && raw.model.trim() ? { model: raw.model.trim() } : {}),
      ...(typeof raw.updatedAt === "string" && raw.updatedAt.trim() ? { updatedAt: raw.updatedAt.trim() } : {}),
    };
  } catch {
    return null;
  }
}

export function saveLastConnection(connection: LastConnection, statePaths: StatePaths = getStatePaths()): void {
  const ip = connection.ip.trim();
  const port = connection.port.trim();
  if (!ip || !isValidPort(port)) return;
  try {
    mkdirSync(statePaths.directory, { recursive: true });
    const existing = getLastConnection(statePaths);
    const model = connection.model?.trim()
      || (existing && existing.ip === ip && existing.port === port ? existing.model : undefined);
    const payload: LastConnection = {
      ip,
      port,
      ...(model ? { model } : {}),
      updatedAt: connection.updatedAt || new Date().toISOString(),
    };
    writeFileSync(statePaths.lastConnection, JSON.stringify(payload, null, 2), "utf-8");
  } catch {
    // Ignore persistence errors
  }
}

export function clearLastConnection(statePaths: StatePaths = getStatePaths()): void {
  removeFile(statePaths.lastConnection);
}

export function resolveExecutable(
  name: "adb" | "scrcpy",
  platform: NodeJS.Platform = process.platform,
  environment: Environment = process.env,
  executablePath: string = process.execPath,
  pathExists: PathExists = existsSync,
): string {
  const paths = platform === "win32" ? win32 : posix;
  const filename = platform === "win32" ? `${name}.exe` : name;
  const configuredDirectory = environment.CAMIO_BIN_DIR?.trim();
  if (configuredDirectory) {
    return paths.join(configuredDirectory, filename);
  }

  const executableDirectory = platform === "win32" ? win32.dirname(executablePath) : posix.dirname(executablePath);
  const bundledPath = paths.join(executableDirectory, "resources", "bin", filename);
  if (pathExists(bundledPath)) {
    return bundledPath;
  }

  if (platform === "win32") {
    const developmentPath = win32.join(process.cwd(), "vendor", "scrcpy-win64", filename);
    if (pathExists(developmentPath)) return developmentPath;
  }

  return filename;
}

const rotations = new Set<string>(ROTATION_OPTIONS);
const qualities = new Set<string>(VIDEO_QUALITY_OPTIONS);
const mirrors = new Set<string>(MIRROR_OPTIONS);

export function parseZoomFactor(value: string): number | null {
  const match = value.trim().match(/^(\d+(?:\.\d+)?)x$/i);
  if (!match) return null;
  const factor = Number(match[1]);
  if (!Number.isFinite(factor) || factor < 1 || factor > 4) return null;
  return factor;
}

function isFiniteInRange(value: unknown, min: number, max: number): boolean {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

export function isStartStreamOptions(value: unknown): value is StartStreamOptions {
  if (typeof value !== "object" || value === null) return false;
  if (!("cameraId" in value) || typeof value.cameraId !== "string") return false;
  if (!("resolution" in value) || typeof value.resolution !== "string") return false;
  if (!("fps" in value) || typeof value.fps !== "string") return false;
  if ("captureFps" in value && value.captureFps !== undefined && typeof value.captureFps !== "string") return false;
  if ("highSpeed" in value && value.highSpeed !== undefined && typeof value.highSpeed !== "boolean") return false;
  if ("serial" in value && value.serial !== undefined && typeof value.serial !== "string") return false;
  if ("rotation" in value && value.rotation !== undefined && (typeof value.rotation !== "string" || !rotations.has(value.rotation))) return false;
  if ("quality" in value && value.quality !== undefined && (typeof value.quality !== "string" || !qualities.has(value.quality))) return false;
  if ("mirror" in value && value.mirror !== undefined && (typeof value.mirror !== "string" || !mirrors.has(value.mirror))) return false;
  if ("zoom" in value && value.zoom !== undefined && (typeof value.zoom !== "string" || parseZoomFactor(value.zoom) === null)) return false;
  if (!isValidExtendedFxFields(value)) return false;
  if ("stayAwake" in value && value.stayAwake !== undefined && typeof value.stayAwake !== "boolean") return false;
  if ("turnScreenOff" in value && value.turnScreenOff !== undefined && typeof value.turnScreenOff !== "boolean") return false;
  if ("videoCodec" in value && value.videoCodec !== undefined && value.videoCodec !== "h264" && value.videoCodec !== "h265") return false;
  return true;
}

const lutPresets = new Set<string>(["none", "teal_orange", "filmic", "cool_crisp", "bw_noir", "golden"]);
const overlayModes = new Set<string>(["none", "lower_third", "frame"]);
const aspectRatios = new Set<string>(["16:9", "4:3", "1:1", "9:16"]);

function isValidExtendedFxFields(value: Record<string, unknown>): boolean {
  if ("panX" in value && value.panX !== undefined && !isFiniteInRange(value.panX, -1.0, 1.0)) return false;
  if ("panY" in value && value.panY !== undefined && !isFiniteInRange(value.panY, -1.0, 1.0)) return false;
  if ("brightness" in value && value.brightness !== undefined && !isFiniteInRange(value.brightness, -80, 80)) return false;
  if ("contrast" in value && value.contrast !== undefined && !isFiniteInRange(value.contrast, 0.5, 2.0)) return false;
  if ("saturation" in value && value.saturation !== undefined && !isFiniteInRange(value.saturation, 0.0, 2.0)) return false;
  if ("toneBoost" in value && value.toneBoost !== undefined && !isFiniteInRange(value.toneBoost, 0.0, 1.0)) return false;
  if ("temperature" in value && value.temperature !== undefined && !isFiniteInRange(value.temperature, -50, 50)) return false;
  if ("tint" in value && value.tint !== undefined && !isFiniteInRange(value.tint, -50, 50)) return false;
  if ("gamma" in value && value.gamma !== undefined && !isFiniteInRange(value.gamma, 0.5, 2.0)) return false;
  if ("sharpness" in value && value.sharpness !== undefined && !isFiniteInRange(value.sharpness, 0.0, 2.0)) return false;
  if ("lut" in value && value.lut !== undefined && (typeof value.lut !== "string" || !lutPresets.has(value.lut))) return false;
  if ("lutStrength" in value && value.lutStrength !== undefined && !isFiniteInRange(value.lutStrength, 0.0, 1.0)) return false;
  if ("privacy" in value && value.privacy !== undefined && typeof value.privacy !== "boolean") return false;
  if ("bokeh" in value && value.bokeh !== undefined && !isFiniteInRange(value.bokeh, 0.0, 1.0)) return false;
  if ("spotlight" in value && value.spotlight !== undefined && !isFiniteInRange(value.spotlight, 0.0, 1.0)) return false;
  if ("faceX" in value && value.faceX !== undefined && !isFiniteInRange(value.faceX, -1.0, 1.0)) return false;
  if ("faceY" in value && value.faceY !== undefined && !isFiniteInRange(value.faceY, -1.0, 1.0)) return false;
  if ("overlayMode" in value && value.overlayMode !== undefined && (typeof value.overlayMode !== "string" || !overlayModes.has(value.overlayMode))) return false;
  if ("overlayText" in value && value.overlayText !== undefined && (typeof value.overlayText !== "string" || value.overlayText.length > 60)) return false;
  if ("aspectRatio" in value && value.aspectRatio !== undefined && (typeof value.aspectRatio !== "string" || !aspectRatios.has(value.aspectRatio))) return false;
  return true;
}

export function isLiveEffectsOptions(value: unknown): value is LiveEffectsOptions {
  if (typeof value !== "object" || value === null) return false;
  if ("rotation" in value && value.rotation !== undefined && (typeof value.rotation !== "string" || !rotations.has(value.rotation))) return false;
  if ("mirror" in value && value.mirror !== undefined && (typeof value.mirror !== "string" || !mirrors.has(value.mirror))) return false;
  if ("zoom" in value && value.zoom !== undefined && (typeof value.zoom !== "string" || parseZoomFactor(value.zoom) === null)) return false;
  if (!isValidExtendedFxFields(value as Record<string, unknown>)) return false;
  if ("stayAwake" in value && value.stayAwake !== undefined && typeof value.stayAwake !== "boolean") return false;
  if ("turnScreenOff" in value && value.turnScreenOff !== undefined && typeof value.turnScreenOff !== "boolean") return false;
  if ("videoCodec" in value && value.videoCodec !== undefined && value.videoCodec !== "h264" && value.videoCodec !== "h265") return false;
  return true;
}

function listVirtualVideoDevices(): Array<{ entry: string; name: string }> {
  const videoDirectory = "/sys/devices/virtual/video4linux";
  if (!existsSync(videoDirectory)) return [];
  return readdirSync(videoDirectory)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .flatMap((entry) => {
      const namePath = join(videoDirectory, entry, "name");
      if (!existsSync(namePath)) return [];
      return [{ entry, name: readFileSync(namePath, "utf-8").trim() }];
    });
}

export function findAllOutputV4l2LoopbackDevices(): string[] {
  try {
    const devices = listVirtualVideoDevices().filter(
      ({ name }) =>
        name !== "Camio-Raw" &&
        name !== "PopDroidCam-Raw" &&
        (((name.includes("Camio") || name.includes("PopDroidCam")) && !name.includes("Raw")) ||
          name.includes("Android") ||
          name.includes("v4l2loopback")),
    );
    devices.sort((a, b) => {
      const rank = (name: string): number => {
        if (name === "Camio") return 0;
        if (name === "PopDroidCam") return 1;
        return 2;
      };
      const rankDiff = rank(a.name) - rank(b.name);
      if (rankDiff !== 0) return rankDiff;
      return a.entry.localeCompare(b.entry, undefined, { numeric: true });
    });
    if (devices.length > 0) return devices.map(({ entry }) => `/dev/${entry}`);
  } catch {
    return ["/dev/video6"];
  }
  return ["/dev/video6"];
}

export function findV4l2LoopbackDevice(): string {
  return findAllOutputV4l2LoopbackDevices()[0] ?? "/dev/video6";
}

export function findRawV4l2LoopbackDevice(): string | null {
  try {
    const devices = listVirtualVideoDevices();
    const raw =
      devices.find(({ name }) => name === "Camio-Raw") ??
      devices.find(({ name }) => name === "PopDroidCam-Raw");
    return raw ? `/dev/${raw.entry}` : null;
  } catch {
    return null;
  }
}

function removeFile(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // Missing state is already clean.
  }
}

function clearProcessState(pid?: number): void {
  const paths = getStatePaths();
  try {
    if (pid && existsSync(paths.pid)) {
      const storedPid = Number.parseInt(readFileSync(paths.pid, "utf-8").trim(), 10);
      if (storedPid !== pid) return;
    }
  } catch {
    return;
  }
  removeFile(paths.pid);
}

export function isRunning(): number | null {
  if (activeProcess?.pid && activeProcess.exitCode === null && !activeProcess.killed) {
    return activeProcess.pid;
  }

  const paths = getStatePaths();
  if (!existsSync(paths.pid)) return null;

  let pid: number;
  try {
    pid = Number.parseInt(readFileSync(paths.pid, "utf-8").trim(), 10);
  } catch {
    return null;
  }
  if (!Number.isInteger(pid) || pid <= 0) {
    removeFile(paths.pid);
    return null;
  }

  try {
    process.kill(pid, 0);
  } catch {
    removeFile(paths.pid);
    if (!streamStarting) stopFxProcess();
    return null;
  }

  if (!isScrcpyCommandLine(readProcessCommandLine(pid))) {
    removeFile(paths.pid);
    if (!streamStarting) stopFxProcess();
    return null;
  }
  return pid;
}

function readProcessCommandLine(pid: number): string {
  if (process.platform === "linux") {
    try {
      return readFileSync(`/proc/${pid}/cmdline`, "utf-8").replace(/\0/g, " ");
    } catch {
      return "";
    }
  }

  if (process.platform !== "win32") return "";
  const command = `(Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}").CommandLine`;
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], {
    encoding: "utf-8",
    timeout: 5000,
    windowsHide: true,
  });
  return result.status === 0 ? result.stdout.trim() : "";
}

export function isScrcpyCommandLine(commandLine: string): boolean {
  return /(^|[/\\\s])scrcpy(?:\.exe)?(?=["\s]|$)/i.test(commandLine) && commandLine.includes("--video-source=camera");
}

export function getCurrentConfig(): Config {
  const config: Config = {};
  const configPath = getStatePaths().config;
  if (!existsSync(configPath)) return config;

  try {
    for (const line of readFileSync(configPath, "utf-8").split("\n")) {
      const separator = line.indexOf("=");
      if (separator <= 0) continue;

      const key = line.slice(0, separator).trim();
      const value = line.slice(separator + 1).trim();
      if (key) config[key] = value;
    }
  } catch {
    return config;
  }
  return config;
}

function checkDependency(name: "adb" | "scrcpy"): DependencyStatus {
  const executable = resolveExecutable(name);
  const args = name === "adb" ? ["version"] : ["--version"];
  const result = spawnSync(executable, args, { timeout: 5000, encoding: "utf-8", windowsHide: true });
  return { available: !result.error && result.status === 0, executable };
}

function isObsInstalled(environment: Environment = process.env, pathExists: PathExists = existsSync): boolean {
  const candidates = [
    environment.ProgramFiles ? join(environment.ProgramFiles, "obs-studio", "bin", "64bit", "obs64.exe") : "",
    environment.LOCALAPPDATA ? join(environment.LOCALAPPDATA, "Programs", "obs-studio", "bin", "64bit", "obs64.exe") : "",
  ];
  return candidates.some((candidate) => candidate.length > 0 && pathExists(candidate));
}

export function getRuntimeInfo(): RuntimeInfo {
  const windows = process.platform === "win32";
  return {
    platform: process.platform,
    output: windows ? "obs" : "v4l2",
    fxPreview: !windows && Boolean(findRawV4l2LoopbackDevice() && resolveFxBinary()),
    captureTitle: windows ? WINDOWS_CAPTURE_TITLE : undefined,
    obsInstalled: windows ? isObsInstalled() : undefined,
    stateDirectory: getStatePaths().directory,
    dependencies: {
      adb: checkDependency("adb"),
      scrcpy: checkDependency("scrcpy"),
    },
  };
}

function checkDependencyAsync(name: "adb" | "scrcpy"): Promise<DependencyStatus> {
  const executable = resolveExecutable(name);
  const args = name === "adb" ? ["version"] : ["--version"];
  return new Promise((resolve) => {
    execFile(executable, args, { timeout: 5000, encoding: "utf-8", windowsHide: true }, (err) => {
      resolve({ available: !err, executable });
    });
  });
}

/** Non-blocking version of `getRuntimeInfo` for Electron startup. */
export async function getRuntimeInfoAsync(): Promise<RuntimeInfo> {
  const windows = process.platform === "win32";
  const [adb, scrcpy] = await Promise.all([
    checkDependencyAsync("adb"),
    checkDependencyAsync("scrcpy"),
  ]);
  return {
    platform: process.platform,
    output: windows ? "obs" : "v4l2",
    fxPreview: !windows && Boolean(findRawV4l2LoopbackDevice() && resolveFxBinary()),
    captureTitle: windows ? WINDOWS_CAPTURE_TITLE : undefined,
    obsInstalled: windows ? isObsInstalled() : undefined,
    stateDirectory: getStatePaths().directory,
    dependencies: { adb, scrcpy },
  };
}

const THERMAL_STATUS_LABELS: Record<number, string> = {
  0: "None",
  1: "Light",
  2: "Moderate",
  3: "Severe",
  4: "Critical",
  5: "Emergency",
  6: "Shutdown",
};

/** Parses `dumpsys battery` output for charge level, charging state, and temperature in °C. */
export function parseBatteryDump(stdout: string): { level: number; charging: boolean; temperatureC?: number } | null {
  const levelMatch = stdout.match(/level:\s*(\d+)/);
  if (!levelMatch) return null;
  const statusMatch = stdout.match(/status:\s*(\d+)/);
  const tempMatch = stdout.match(/temperature:\s*(-?\d+)/);
  let temperatureC: number | undefined;
  if (tempMatch) {
    const tenths = Number.parseInt(tempMatch[1], 10);
    if (Number.isFinite(tenths) && tenths > -200 && tenths < 1200) {
      temperatureC = Math.round(tenths) / 10;
    }
  }
  return {
    level: Number.parseInt(levelMatch[1], 10),
    charging: statusMatch ? Number.parseInt(statusMatch[1], 10) === 2 : false,
    ...(temperatureC !== undefined ? { temperatureC } : {}),
  };
}

/** Parses `dumpsys thermalservice` output (Android 10+) for throttling status. */
export function parseThermalServiceDump(stdout: string): { thermalStatus: number | null } {
  const numericMatch = stdout.match(/(?:Current thermal status|mStatus)[=:\s]+(\d+)/i);
  if (numericMatch) {
    const status = Number.parseInt(numericMatch[1], 10);
    if (Number.isFinite(status) && status >= 0 && status <= 6) {
      return { thermalStatus: status };
    }
  }
  const namedMatch = stdout.match(/THERMAL_STATUS_(NONE|LIGHT|MODERATE|SEVERE|CRITICAL|EMERGENCY|SHUTDOWN)/i);
  if (namedMatch) {
    const map: Record<string, number> = {
      NONE: 0,
      LIGHT: 1,
      MODERATE: 2,
      SEVERE: 3,
      CRITICAL: 4,
      EMERGENCY: 5,
      SHUTDOWN: 6,
    };
    const status = map[namedMatch[1].toUpperCase()];
    if (status !== undefined) return { thermalStatus: status };
  }
  return { thermalStatus: null };
}

/** Classifies device thermal severity from battery °C and Android thermal throttling status. */
export function classifyThermalLevel(
  temperatureC: number | null,
  thermalStatus: number | null,
): { level: ThermalLevel; throttlingLabel: string } {
  const throttlingLabel = thermalStatus !== null ? (THERMAL_STATUS_LABELS[thermalStatus] ?? "Unknown") : "Unknown";
  if ((temperatureC !== null && temperatureC >= 45) || (thermalStatus !== null && thermalStatus >= 3)) {
    return { level: "critical", throttlingLabel };
  }
  if ((temperatureC !== null && temperatureC >= 43) || thermalStatus === 2) {
    return { level: "hot", throttlingLabel };
  }
  if ((temperatureC !== null && temperatureC >= 40) || thermalStatus === 1) {
    return { level: "warm", throttlingLabel };
  }
  return { level: "normal", throttlingLabel };
}

export function getBatteryInfo(serial?: string): { level: number; charging: boolean; temperatureC?: number } | null {
  try {
    const args = serial ? ["-s", serial, "shell", "dumpsys", "battery"] : ["shell", "dumpsys", "battery"];
    const result = spawnSync(resolveExecutable("adb"), args, { timeout: 3000, encoding: "utf-8", windowsHide: true });
    if (result.status !== 0) return null;
    return parseBatteryDump(result.stdout);
  } catch {
    return null;
  }
}

async function getBatteryInfoAsync(serial?: string): Promise<{ level: number; charging: boolean; temperatureC?: number } | null> {
  const args = serial ? ["-s", serial, "shell", "dumpsys", "battery"] : ["shell", "dumpsys", "battery"];
  const stdout = await execAdbAsync(args, 3000);
  return stdout ? parseBatteryDump(stdout) : null;
}

const thermalInfoCache = new Map<string, DeviceThermalInfo>();

function execAdbAsync(args: string[], timeoutMs: number = 2500): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(resolveExecutable("adb"), args, { timeout: timeoutMs, encoding: "utf-8", windowsHide: true }, (err, stdout) => {
      if (err) {
        resolve(null);
        return;
      }
      resolve(stdout ?? "");
    });
  });
}

/** Fetches live battery temperature and Android thermalservice throttling status without blocking the event loop. */
export async function getDeviceThermalInfo(serial?: string): Promise<DeviceThermalInfo> {
  const cacheKey = serial || "__default__";
  const now = Date.now();
  const cached = thermalInfoCache.get(cacheKey);
  if (cached && now - cached.updatedAt < 4000) {
    return cached;
  }

  const prefix = serial ? ["-s", serial] : [];
  const [batteryOut, thermalOut] = await Promise.all([
    execAdbAsync([...prefix, "shell", "dumpsys", "battery"]),
    execAdbAsync([...prefix, "shell", "dumpsys", "thermalservice"]),
  ]);

  const parsedBattery = batteryOut ? parseBatteryDump(batteryOut) : null;
  const parsedThermal = thermalOut ? parseThermalServiceDump(thermalOut) : { thermalStatus: null };
  const temperatureC = parsedBattery?.temperatureC ?? null;
  const thermalStatus = parsedThermal.thermalStatus;
  const { level, throttlingLabel } = classifyThermalLevel(temperatureC, thermalStatus);

  const info: DeviceThermalInfo = {
    temperatureC,
    thermalStatus,
    level,
    throttlingLabel,
    updatedAt: now,
  };
  thermalInfoCache.set(cacheKey, info);
  return info;
}

export interface ThermalGuardState {
  tier: 0 | 1 | 2 | 3;
  consecutiveHot: number;
  lastStepMs: number;
}

export interface ThermalGuardInput {
  temperatureC: number | null;
  thermalStatus: number | null;
  actualFps: number | null;
  targetFps: number;
  droppedFrames: number | null;
  currentResolution: string;
  availableResolutions: string[];
  availableFps: string[];
  currentQuality: VideoQuality;
  turnScreenOff: boolean;
  nowMs: number;
}

export type ThermalGuardDecision =
  | { action: "none" }
  | { action: "screen-off"; tier: 1; reason: string }
  | {
      action: "restart";
      tier: 2 | 3;
      resolution: string;
      fps: string;
      quality: VideoQuality;
      turnScreenOff: boolean;
      reason: string;
    };

export function createThermalGuardState(): ThermalGuardState {
  return { tier: 0, consecutiveHot: 0, lastStepMs: 0 };
}

const QUALITY_STEP_DOWN: Record<VideoQuality, VideoQuality> = {
  max: "ultra",
  ultra: "high",
  high: "medium",
  medium: "low",
  low: "low",
};

function resolutionPixels(res: string): number {
  const [w, h] = res.split("x").map((n) => Number.parseInt(n, 10));
  return Number.isFinite(w) && Number.isFinite(h) ? w * h : 0;
}

function pickCoolerResolution(currentResolution: string, availableResolutions: string[]): string {
  const currentPx = resolutionPixels(currentResolution);
  if (currentPx <= 1280 * 720) return currentResolution;
  if (availableResolutions.includes("1280x720")) return "1280x720";
  const smaller = availableResolutions
    .filter((r) => {
      const px = resolutionPixels(r);
      return px > 0 && px < currentPx;
    })
    .sort((a, b) => resolutionPixels(b) - resolutionPixels(a));
  return smaller[0] ?? currentResolution;
}

/**
 * Evaluates thermal telemetry + frame drop stats with hysteresis and cooldown
 * to step down power/FPS/bitrate/resolution progressively without thrashing.
 */
export function evaluateThermalGuard(state: ThermalGuardState, input: ThermalGuardInput): ThermalGuardDecision {
  const { level } = classifyThermalLevel(input.temperatureC, input.thermalStatus);
  const fpsDroppingWhileWarm =
    input.temperatureC !== null &&
    input.temperatureC >= 40 &&
    input.actualFps !== null &&
    input.actualFps < input.targetFps * 0.85 &&
    (input.droppedFrames ?? 0) > 0;

  const isCritical = level === "critical";
  const isHot = level === "hot" || fpsDroppingWhileWarm;
  const isWarm = level === "warm" || isHot || isCritical;

  if (!isWarm) {
    state.consecutiveHot = 0;
    if (input.temperatureC !== null && input.temperatureC < 38) {
      state.tier = 0;
    }
    return { action: "none" };
  }

  // Tier 1: Zero-interruption Screen Off as soon as device gets warm
  if (!input.turnScreenOff) {
    state.tier = Math.max(state.tier, 1) as 0 | 1 | 2 | 3;
    const tempText = input.temperatureC !== null ? `${input.temperatureC.toFixed(1)}°C` : "thermal throttling";
    return {
      action: "screen-off",
      tier: 1,
      reason: `Phone warm (${tempText}) — turned screen off to reduce heat.`,
    };
  }

  if (!isHot && !isCritical) {
    state.consecutiveHot = 0;
    return { action: "none" };
  }

  state.consecutiveHot += 1;
  // Require 2 consecutive hot/critical readings and 60s cooldown between restarts
  if (state.consecutiveHot < 2 || input.nowMs - state.lastStepMs < 60_000) {
    return { action: "none" };
  }

  const tempLabel = input.temperatureC !== null ? `${input.temperatureC.toFixed(1)}°C` : "high thermal load";

  // Tier 3: Critical heat -> step down resolution to 720p (if higher), low bitrate, <=30fps
  if (isCritical) {
    const nextRes = pickCoolerResolution(input.currentResolution, input.availableResolutions);
    const nextFps =
      input.targetFps > 30 && input.availableFps.includes("30")
        ? "30"
        : input.targetFps > 24 && input.availableFps.includes("24")
          ? "24"
          : String(input.targetFps);
    const nextQuality: VideoQuality = "low";
    if (nextRes !== input.currentResolution || nextFps !== String(input.targetFps) || nextQuality !== input.currentQuality) {
      state.tier = 3;
      state.consecutiveHot = 0;
      state.lastStepMs = input.nowMs;
      return {
        action: "restart",
        tier: 3,
        resolution: nextRes,
        fps: nextFps,
        quality: nextQuality,
        turnScreenOff: true,
        reason: `Critical heat (${tempLabel}) — stepped down to ${nextRes} @ ${nextFps}fps (${VIDEO_QUALITY_BITRATES[nextQuality]}bps).`,
      };
    }
    return { action: "none" };
  }

  // Tier 2: Hot -> keep resolution (preserves virtual cam consumers), step down FPS & bitrate
  let nextFps = String(input.targetFps);
  let nextQuality: VideoQuality = input.currentQuality;

  if (input.targetFps > 30 && input.availableFps.includes("30")) {
    nextFps = "30";
    if (nextQuality === "max" || nextQuality === "ultra") {
      nextQuality = "high";
    }
  } else if (nextQuality !== "low") {
    nextQuality = QUALITY_STEP_DOWN[nextQuality];
  } else if (input.targetFps > 24 && input.availableFps.includes("24")) {
    nextFps = "24";
  }

  if (nextFps !== String(input.targetFps) || nextQuality !== input.currentQuality) {
    state.tier = 2;
    state.consecutiveHot = 0;
    state.lastStepMs = input.nowMs;
    return {
      action: "restart",
      tier: 2,
      resolution: input.currentResolution,
      fps: nextFps,
      quality: nextQuality,
      turnScreenOff: true,
      reason: `Phone hot (${tempLabel}) — stepped down to ${nextFps}fps · ${VIDEO_QUALITY_BITRATES[nextQuality]}bps to prevent frame drops.`,
    };
  }

  return { action: "none" };
}

function persistWifiDeviceConnection(devices: Device[]): void {
  const wifiDevice = devices.find((d) => d.type === "WiFi" && d.state === "device");
  if (!wifiDevice) return;
  const lastColon = wifiDevice.serial.lastIndexOf(":");
  if (lastColon <= 0) return;
  const ip = wifiDevice.serial.slice(0, lastColon);
  const port = wifiDevice.serial.slice(lastColon + 1);
  const existing = getLastConnection();
  if (
    !existing ||
    existing.ip !== ip ||
    existing.port !== port ||
    (wifiDevice.model && existing.model !== wifiDevice.model)
  ) {
    saveLastConnection({ ip, port, model: wifiDevice.model });
  }
}

export function getDevices(): Device[] {
  try {
    const result = spawnSync(resolveExecutable("adb"), ["devices", "-l"], {
      timeout: 5000,
      encoding: "utf-8",
      windowsHide: true,
    });
    if (result.error || result.status !== 0) return [];

    const devices = parseAdbDevices(result.stdout).map((device) => {
      const batteryInfo = device.state === "device" ? getBatteryInfo(device.serial) : null;
      const thermalLevel =
        batteryInfo?.temperatureC !== undefined ? classifyThermalLevel(batteryInfo.temperatureC, null).level : undefined;
      return {
        ...device,
        battery: batteryInfo?.level,
        charging: batteryInfo?.charging,
        ...(batteryInfo?.temperatureC !== undefined ? { temperatureC: batteryInfo.temperatureC } : {}),
        ...(thermalLevel !== undefined ? { thermalLevel } : {}),
      };
    });

    persistWifiDeviceConnection(devices);
    return devices;
  } catch {
    return [];
  }
}

/** Non-blocking version of `getDevices` for Electron main process. */
export async function getDevicesAsync(): Promise<Device[]> {
  try {
    const stdout = await execAdbAsync(["devices", "-l"], 5000);
    if (!stdout) return [];

    const parsed = parseAdbDevices(stdout);
    const devices = await Promise.all(
      parsed.map(async (device) => {
        const batteryInfo = device.state === "device" ? await getBatteryInfoAsync(device.serial) : null;
        const thermalLevel =
          batteryInfo?.temperatureC !== undefined ? classifyThermalLevel(batteryInfo.temperatureC, null).level : undefined;
        return {
          ...device,
          battery: batteryInfo?.level,
          charging: batteryInfo?.charging,
          ...(batteryInfo?.temperatureC !== undefined ? { temperatureC: batteryInfo.temperatureC } : {}),
          ...(thermalLevel !== undefined ? { thermalLevel } : {}),
        };
      }),
    );

    persistWifiDeviceConnection(devices);
    return devices;
  } catch {
    return [];
  }
}

export function parseAdbDevices(output: string): Device[] {
  const devices: Device[] = [];
  for (const line of output.trim().split(/\r?\n/).slice(1)) {
      if (!line.trim()) continue;

      const parts = line.trim().split(/\s+/);
      const serial = parts[0];
      const rawState = parts[1];
      if (!serial || !rawState) continue;
      const state = rawState === "no" && parts[2]?.startsWith("permissions") ? "no permissions" : rawState;

      const modelMatch = line.match(/model:(\S+)/);
      const model = modelMatch ? modelMatch[1].replace(/_/g, " ") : undefined;
      const isWifi = serial.includes(":") || serial.includes("_adb-tls-connect") || serial.includes("._adb");
      devices.push({
        serial,
        state,
        type: isWifi ? "WiFi" : "USB",
        model,
      });
  }
  return devices;
}

export function parseTrackDevicesFrames(buf: Buffer): { frames: string[]; rest: Buffer } {
  const frames: string[] = [];
  let offset = 0;
  while (buf.length - offset >= 4) {
    const lenHex = buf.subarray(offset, offset + 4).toString("ascii");
    if (!/^[0-9a-fA-F]{4}$/.test(lenHex)) {
      return { frames, rest: Buffer.alloc(0) };
    }
    const len = Number.parseInt(lenHex, 16);
    if (buf.length - offset < 4 + len) {
      break;
    }
    frames.push(buf.subarray(offset + 4, offset + 4 + len).toString("utf-8"));
    offset += 4 + len;
  }
  return { frames, rest: buf.subarray(offset) };
}

/** Watches `adb track-devices` and invokes `onChange` whenever connected devices change. */
export function watchAdbDevices(onChange: (devices: Device[]) => void): () => void {
  let stopped = false;
  let child: ChildProcess | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let lastSignature: string | null = null;

  const scheduleEmit = (force = false) => {
    if (stopped) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      if (stopped) return;
      void getDevicesAsync().then((devices) => {
        if (stopped) return;
        const signature = devices.map((d) => `${d.serial}:${d.state}:${d.type}`).join("|");
        if (!force && signature === lastSignature) return;
        lastSignature = signature;
        onChange(devices);
      });
    }, 60);
  };

  const startTracker = () => {
    if (stopped) return;
    const adbPath = resolveExecutable("adb");
    let buffer: Buffer = Buffer.alloc(0);
    let sawFirstFrame = false;

    try {
      child = spawn(adbPath, ["track-devices"], {
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      });
    } catch {
      reconnectTimer = setTimeout(startTracker, 2000);
      return;
    }

    child.stdout?.on("data", (chunk: Buffer | string) => {
      const data = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      buffer = buffer.length === 0 ? data : Buffer.concat([buffer, data]);
      const parsed = parseTrackDevicesFrames(buffer);
      buffer = parsed.rest;
      if (parsed.frames.length > 0) {
        const force = sawFirstFrame;
        sawFirstFrame = true;
        scheduleEmit(force);
      }
    });

    const scheduleRestart = (delayMs: number) => {
      child = null;
      if (stopped) return;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(startTracker, delayMs);
    };

    child.on("error", () => scheduleRestart(2000));
    child.on("exit", () => scheduleRestart(1000));
  };

  startTracker();

  return () => {
    stopped = true;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (child && !child.killed) {
      try {
        child.kill();
      } catch {
        // Ignore cleanup errors.
      }
    }
    child = null;
  };
}

function formatCameraLensLabel(cam: Camera): string | undefined {
  if (cam.logical && cam.logical.length > 0) {
    const base = `Multi [${cam.logical.join(",")}]`;
    return cam.eq35Mm !== undefined ? `${base} (${cam.eq35Mm}mm)` : base;
  }
  if (cam.minFocus !== undefined && cam.minFocus >= 25) {
    return cam.eq35Mm !== undefined ? `Macro (${cam.eq35Mm}mm)` : "Macro";
  }
  if (cam.eq35Mm !== undefined) {
    const [w, h] = (cam.sensorSize ?? "").split("x").map(Number);
    const mp = w > 0 && h > 0 ? (w * h) / 1_000_000 : undefined;
    let role = "Main";
    if (cam.eq35Mm <= 20) role = "Ultrawide";
    else if (cam.eq35Mm >= 45) role = "Telephoto";
    else if (mp !== undefined && mp <= 2.5) role = "Aux";
    return `${role} (${cam.eq35Mm}mm)`;
  }
  if (cam.focalMm !== undefined) {
    return `${cam.focalMm}mm`;
  }
  return undefined;
}

function getCameraCloneSignature(cam: Camera): string | null {
  if (!cam.sensorSize || cam.focalMm === undefined) return null;
  return `${cam.facing}|${cam.sensorSize}|${cam.focalMm}|${cam.minFocus ?? ""}`;
}

export function getCameraSizes(serial?: string): Record<string, Camera> {
  try {
    const args = ["--video-source=camera", "--list-camera-sizes"];
    if (serial) args.push(`--serial=${serial}`);

    const result = spawnSync(resolveExecutable("scrcpy"), args, {
      timeout: 15000,
      encoding: "utf-8",
      windowsHide: true,
      env: getScrcpySpawnEnv(),
    });
    return parseCameraSizes(result.stdout + result.stderr);
  } catch {
    return {};
  }
}

export function parseCameraSizes(output: string): Record<string, Camera> {
  const cameras: Record<string, Camera> = {};
  const seenSignatures = new Set<string>();
  let currentId: string | null = null;
  let inHighSpeed = false;

  for (const line of output.split(/\r?\n/)) {
    const headerMatch = line.match(/--camera-id=([^\s]+)\s+\((\w+),\s*(\d+x\d+),\s*fps=[{\[]([^}\]]+)[}\]]([^)]*)\)/);
    if (headerMatch) {
      const id = headerMatch[1];
      const facing = headerMatch[2];
      const sensorSize = headerMatch[3];
      const fps = headerMatch[4].split(",").map((item) => item.trim());
      const extra = headerMatch[5] ?? "";
      inHighSpeed = false;

      const cam: Camera = { facing, fps, resolutions: [] };
      const focalMatch = extra.match(/focal=(\d+(?:\.\d+)?)mm/);
      const eq35Match = extra.match(/eq35=(\d+)mm/);
      const minFocusMatch = extra.match(/min-focus=(\d+(?:\.\d+)?)/);
      const logicalMatch = extra.match(/logical=\[([^\]]*)\]/);

      const hasExtendedMeta = Boolean(focalMatch || eq35Match || minFocusMatch || logicalMatch);
      if (hasExtendedMeta) {
        cam.sensorSize = sensorSize;
        if (focalMatch) cam.focalMm = Number.parseFloat(focalMatch[1]);
        if (eq35Match) cam.eq35Mm = Number.parseInt(eq35Match[1], 10);
        if (minFocusMatch) cam.minFocus = Number.parseFloat(minFocusMatch[1]);
        if (logicalMatch) {
          const phys = logicalMatch[1].split(",").map((s) => s.trim()).filter(Boolean);
          if (phys.length > 0) cam.logical = phys;
        }
        const label = formatCameraLensLabel(cam);
        if (label) cam.label = label;
      }

      // Filter vendor HAL clone aliases (e.g. Xiaomi IDs 100/101 mirroring 0/1).
      const numericId = /^\d+$/.test(id) ? Number.parseInt(id, 10) : -1;
      const sig = !cam.logical ? getCameraCloneSignature(cam) : null;
      if (numericId >= 100 && sig && seenSignatures.has(sig)) {
        currentId = null;
        continue;
      }
      if (sig) seenSignatures.add(sig);

      currentId = id;
      cameras[currentId] = cam;
      continue;
    }

    if (!currentId) continue;
    if (/High speed capture/i.test(line)) {
      inHighSpeed = true;
      continue;
    }

    const hsMatch = line.match(/^\s+-\s*(\d+x\d+)\s+\(fps=[{\[]([^}\]]+)[}\]]\)/);
    if (hsMatch && inHighSpeed) {
      const res = hsMatch[1];
      const hsFps = hsMatch[2].split(",").map((item) => item.trim()).filter(Boolean);
      const cam = cameras[currentId];
      if (!cam.resolutions.includes(res)) cam.resolutions.push(res);
      if (!cam.highSpeedFps) cam.highSpeedFps = {};
      cam.highSpeedFps[res] = hsFps;
      continue;
    }

    const resolutionMatch = line.match(/^\s+-\s*(\d+x\d+)/);
    if (resolutionMatch && !cameras[currentId].resolutions.includes(resolutionMatch[1])) {
      cameras[currentId].resolutions.push(resolutionMatch[1]);
    }
  }
  for (const [id, cam] of Object.entries(cameras)) {
    if (cam.resolutions.length === 0) delete cameras[id];
  }
  return cameras;
}

export function adbConnectDetailed(ip: string, port: string): AdbConnectResult {
  const cleanIp = ip.trim();
  const cleanPort = (port || "5555").trim();
  if (!cleanIp || /\s/.test(cleanIp)) {
    return { success: false, ip: cleanIp, port: cleanPort, error: "Enter a valid IP address (e.g., 192.168.1.100)." };
  }
  if (!isValidPort(cleanPort)) {
    return { success: false, ip: cleanIp, port: cleanPort, error: "Enter a valid port between 1 and 65535." };
  }
  try {
    const result = spawnSync(resolveExecutable("adb"), ["connect", `${cleanIp}:${cleanPort}`], {
      timeout: 10000,
      encoding: "utf-8",
      windowsHide: true,
    });
    const combined = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
    const lower = combined.toLowerCase();
    if (lower.includes("connected")) {
      saveLastConnection({ ip: cleanIp, port: cleanPort });
      return { success: true, ip: cleanIp, port: cleanPort };
    }
    if (lower.includes("failed to authenticate")) {
      return {
        success: false,
        ip: cleanIp,
        port: cleanPort,
        error: "Authentication failed. Approve the Wireless Debugging prompt on your phone.",
      };
    }
    if (lower.includes("connection refused")) {
      return {
        success: false,
        ip: cleanIp,
        port: cleanPort,
        error: `Connection refused at ${cleanIp}:${cleanPort}. Ensure Wireless Debugging is enabled (port may have changed).`,
      };
    }
    if (result.error && (result.error as NodeJS.ErrnoException).code === "ETIMEDOUT") {
      return {
        success: false,
        ip: cleanIp,
        port: cleanPort,
        error: `Timed out connecting to ${cleanIp}:${cleanPort}. Ensure phone and PC are on the same Wi-Fi network.`,
      };
    }
    if (result.error && (result.error as NodeJS.ErrnoException).code === "ENOENT") {
      return {
        success: false,
        ip: cleanIp,
        port: cleanPort,
        error: "ADB executable not found. Install Android Platform Tools.",
      };
    }
    return {
      success: false,
      ip: cleanIp,
      port: cleanPort,
      error: combined || `Could not connect to ${cleanIp}:${cleanPort}. Check IP, port, and Wireless Debugging.`,
    };
  } catch (err) {
    return {
      success: false,
      ip: cleanIp,
      port: cleanPort,
      error: err instanceof Error ? err.message : `Could not connect to ${cleanIp}:${cleanPort}.`,
    };
  }
}

export function adbConnect(ip: string, port: string): boolean {
  return adbConnectDetailed(ip, port).success;
}

export function adbPair(ip: string, port: string, code: string): boolean {
  if (!ip.trim() || !/^\d{1,5}$/.test(port) || !/^\d{6}$/.test(code)) return false;
  try {
    const result = spawnSync(resolveExecutable("adb"), ["pair", `${ip}:${port}`, code], {
      timeout: 15000,
      encoding: "utf-8",
      windowsHide: true,
    });
    const output = `${result.stdout}${result.stderr}`.toLowerCase();
    return output.includes("success") || output.includes("paired");
  } catch {
    return false;
  }
}

export function adbDisconnect(): void {
  spawnSync(resolveExecutable("adb"), ["disconnect"], { timeout: 5000, windowsHide: true });
}

export function adbKillServer(): void {
  spawnSync(resolveExecutable("adb"), ["kill-server"], { timeout: 5000, windowsHide: true });
}

export interface WirelessLatencyResult {
  latencyMs: number | null;
  method: "tcp" | "adb" | "unavailable";
  error?: string;
}

const mdnsEndpointCache = new Map<string, { host: string; port: number; expiresAt: number }>();

/** Extracts host and port from a wireless ADB serial like `192.168.1.50:5555` or `[::1]:5555`. */
export function parseWirelessEndpoint(serial: string): { host: string; port: number } | null {
  const trimmed = serial.trim();
  if (!trimmed) return null;

  const ipv6Match = trimmed.match(/^\[([^\]]+)\]:(\d{1,5})$/);
  if (ipv6Match) {
    const port = Number(ipv6Match[2]);
    if (port >= 1 && port <= 65535) {
      return { host: ipv6Match[1], port };
    }
    return null;
  }

  const hostPortMatch = trimmed.match(/^([^:\s]+):(\d{1,5})$/);
  if (hostPortMatch) {
    const port = Number(hostPortMatch[2]);
    if (port >= 1 && port <= 65535) {
      return { host: hostPortMatch[1], port };
    }
  }

  return null;
}

function measureTcpConnectLatency(host: string, port: number, timeoutMs: number): Promise<number | null> {
  return new Promise((resolve) => {
    let settled = false;
    const start = performance.now();
    const socket = createConnection({ host, port });
    socket.setNoDelay(true);
    socket.setTimeout(timeoutMs);

    const finish = (latencyMs: number | null) => {
      if (settled) return;
      settled = true;
      socket.removeAllListeners();
      socket.destroy();
      resolve(latencyMs);
    };

    socket.once("connect", () => {
      finish(Math.max(1, Math.round(performance.now() - start)));
    });
    socket.once("timeout", () => finish(null));
    socket.once("error", () => finish(null));
  });
}

async function resolveMdnsEndpoint(serial: string): Promise<{ host: string; port: number } | null> {
  const cached = mdnsEndpointCache.get(serial);
  if (cached && cached.expiresAt > Date.now()) {
    return { host: cached.host, port: cached.port };
  }

  return new Promise((resolve) => {
    execFile(
      resolveExecutable("adb"),
      ["mdns", "services"],
      { timeout: 1500, encoding: "utf-8", windowsHide: true },
      (err, stdout) => {
        if (err || !stdout) {
          resolve(null);
          return;
        }
        const endpoints = parseAdbMdnsServicesOutput(stdout, "_adb-tls-connect._tcp");
        const match = endpoints.find((ep) => ep.instance && serial.startsWith(ep.instance));
        const port = match ? Number(match.port) : NaN;
        if (match && Number.isInteger(port) && port >= 1 && port <= 65535) {
          const resolved = { host: match.ip, port };
          mdnsEndpointCache.set(serial, { ...resolved, expiresAt: Date.now() + 30_000 });
          resolve(resolved);
          return;
        }
        resolve(null);
      }
    );
  });
}

function measureAdbRoundtripLatency(serial: string, timeoutMs: number): Promise<number | null> {
  return new Promise((resolve) => {
    const start = performance.now();
    execFile(
      resolveExecutable("adb"),
      ["-s", serial, "shell", "true"],
      { timeout: timeoutMs, encoding: "utf-8", windowsHide: true },
      (err) => {
        if (err) {
          resolve(null);
          return;
        }
        resolve(Math.max(1, Math.round(performance.now() - start)));
      }
    );
  });
}

/** Measures real-time network latency (ms) to a wireless ADB device. */
export async function measureWirelessLatency(serial: string, timeoutMs = 1500): Promise<WirelessLatencyResult> {
  const cleanSerial = serial.trim();
  if (!cleanSerial) {
    return { latencyMs: null, method: "unavailable", error: "Missing device serial" };
  }

  const isMdns = cleanSerial.includes("_adb-tls-connect") || cleanSerial.includes("._adb");
  let endpoint = parseWirelessEndpoint(cleanSerial);
  if (!endpoint && isMdns) {
    endpoint = await resolveMdnsEndpoint(cleanSerial);
  }

  if (endpoint) {
    const latencyMs = await measureTcpConnectLatency(endpoint.host, endpoint.port, timeoutMs);
    return {
      latencyMs,
      method: "tcp",
      ...(latencyMs === null ? { error: `Timed out reaching ${endpoint.host}:${endpoint.port}` } : {}),
    };
  }

  if (isMdns) {
    const latencyMs = await measureAdbRoundtripLatency(cleanSerial, timeoutMs);
    return {
      latencyMs,
      method: "adb",
      ...(latencyMs === null ? { error: "ADB round-trip timed out" } : {}),
    };
  }

  return { latencyMs: null, method: "unavailable" };
}

export interface WirelessAdbEndpoint {
  instance?: string;
  ip: string;
  port: string;
}

export type QrPairingPhase = "idle" | "waiting" | "pairing" | "paired" | "connected" | "error" | "cancelled";

export interface QrPairingStatus {
  sessionId: string | null;
  phase: QrPairingPhase;
  qrDataUrl?: string;
  payload?: string;
  message: string;
  deviceIp?: string;
  connectedSerial?: string;
}

function parseAvahiResolvedLines(output: string): WirelessAdbEndpoint[] {
  const seen = new Set<string>();
  const endpoints: WirelessAdbEndpoint[] = [];
  for (const line of output.split(/\r?\n/)) {
    if (!line.startsWith("=;")) continue;
    const parts = line.split(";");
    const protocol = parts[2]?.trim();
    const instance = parts[3]?.trim() || undefined;
    const ip = parts[7]?.trim();
    const port = parts[8]?.trim();
    if (protocol !== "IPv4" || !ip || !port || !/^\d{1,5}$/.test(port)) continue;
    const key = `${ip}:${port}`;
    if (seen.has(key)) continue;
    seen.add(key);
    endpoints.push(instance ? { instance, ip, port } : { ip, port });
  }
  return endpoints;
}

/** Parses `avahi-browse -trp _adb-tls-connect._tcp` output for resolved IPv4 endpoints. */
export function parseMdnsAdbConnectServices(output: string): WirelessAdbEndpoint[] {
  return parseAvahiResolvedLines(output).map(({ ip, port }) => ({ ip, port }));
}

/** Parses `avahi-browse` resolved lines for `_adb-tls-pairing._tcp` endpoints. */
export function parseMdnsAdbPairingServices(output: string): WirelessAdbEndpoint[] {
  return parseAvahiResolvedLines(output);
}

/** Parses `adb mdns services` output for matching service type endpoints. */
export function parseAdbMdnsServicesOutput(output: string, serviceType: string): WirelessAdbEndpoint[] {
  const seen = new Set<string>();
  const endpoints: WirelessAdbEndpoint[] = [];
  for (const line of output.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = trimmed.match(/^([^\t\s]+)\s+([^\t\s]+)\s+(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/);
    if (!match) continue;
    const [, instance, type, ip, port] = match;
    if (!type.includes(serviceType)) continue;
    const key = `${ip}:${port}`;
    if (seen.has(key)) continue;
    seen.add(key);
    endpoints.push({ instance, ip, port });
  }
  return endpoints;
}

function readDnsName(buf: Buffer, startOffset: number): { name: string; nextOffset: number } | null {
  const labels: string[] = [];
  let offset = startOffset;
  let jumped = false;
  let endOffset = startOffset;
  let guard = 0;

  while (offset < buf.length && guard++ < 64) {
    const len = buf[offset];
    if (len === 0) {
      if (!jumped) endOffset = offset + 1;
      return { name: labels.join("."), nextOffset: endOffset };
    }
    if ((len & 0xc0) === 0xc0) {
      if (offset + 1 >= buf.length) return null;
      const ptr = ((len & 0x3f) << 8) | buf[offset + 1];
      if (!jumped) endOffset = offset + 2;
      jumped = true;
      offset = ptr;
      continue;
    }
    if (offset + 1 + len > buf.length) return null;
    labels.push(buf.subarray(offset + 1, offset + 1 + len).toString("utf-8"));
    offset += 1 + len;
    if (!jumped) endOffset = offset;
  }
  return null;
}

function getLocalIpv4Addresses(): string[] {
  const addrs: string[] = [];
  const ifaces = networkInterfaces();
  for (const list of Object.values(ifaces)) {
    for (const info of list ?? []) {
      if (info.family === "IPv4" && !info.internal && info.address) {
        addrs.push(info.address);
      }
    }
  }
  return addrs;
}

export function parseMdnsServicePacketDetails(
  packet: Buffer,
  fallbackIp: string,
  serviceFragment: string,
  knownHosts?: Map<string, string>,
): { endpoints: WirelessAdbEndpoint[]; ptrTargets: string[] } {
  if (packet.length < 12) return { endpoints: [], ptrTargets: [] };
  const qdCount = packet.readUInt16BE(4);
  const anCount = packet.readUInt16BE(6);
  const nsCount = packet.readUInt16BE(8);
  const arCount = packet.readUInt16BE(10);
  let offset = 12;

  for (let i = 0; i < qdCount; i += 1) {
    const q = readDnsName(packet, offset);
    if (!q || q.nextOffset + 4 > packet.length) return { endpoints: [], ptrTargets: [] };
    offset = q.nextOffset + 4;
  }

  const srvs: Array<{ instance: string; target: string; port: string }> = [];
  const ptrTargets: string[] = [];
  const ipv4ByHost = new Map<string, string>();
  const totalRRs = anCount + nsCount + arCount;

  for (let i = 0; i < totalRRs; i += 1) {
    const nameRes = readDnsName(packet, offset);
    if (!nameRes || nameRes.nextOffset + 10 > packet.length) break;
    const type = packet.readUInt16BE(nameRes.nextOffset);
    const rdLength = packet.readUInt16BE(nameRes.nextOffset + 8);
    const rdataStart = nameRes.nextOffset + 10;
    const rdataEnd = rdataStart + rdLength;
    if (rdataEnd > packet.length) break;

    if (type === 12) {
      // PTR record: target service instance name
      const ptrRes = readDnsName(packet, rdataStart);
      if (ptrRes && (nameRes.name.includes(serviceFragment) || ptrRes.name.includes(serviceFragment))) {
        ptrTargets.push(ptrRes.name);
      }
    } else if (type === 33 && rdLength >= 6) {
      // SRV record: priority(2), weight(2), port(2), target(name)
      const port = packet.readUInt16BE(rdataStart + 4);
      const targetRes = readDnsName(packet, rdataStart + 6);
      if (port > 0 && targetRes && nameRes.name.includes(serviceFragment)) {
        const instance = nameRes.name.split(`.${serviceFragment}`)[0];
        srvs.push({ instance, target: targetRes.name, port: String(port) });
      }
    } else if (type === 1 && rdLength === 4) {
      // A record: IPv4
      const ip = `${packet[rdataStart]}.${packet[rdataStart + 1]}.${packet[rdataStart + 2]}.${packet[rdataStart + 3]}`;
      ipv4ByHost.set(nameRes.name, ip);
      knownHosts?.set(nameRes.name, ip);
    }

    offset = rdataEnd;
  }

  const usableFallback =
    fallbackIp && fallbackIp !== "127.0.0.1" && fallbackIp !== "0.0.0.0" ? fallbackIp : undefined;

  const endpoints: WirelessAdbEndpoint[] = [];
  for (const srv of srvs) {
    const ip = ipv4ByHost.get(srv.target) ?? knownHosts?.get(srv.target) ?? usableFallback;
    if (!ip) continue;
    endpoints.push({
      instance: srv.instance,
      ip,
      port: srv.port,
    });
  }

  return {
    endpoints,
    ptrTargets,
  };
}

/** Extracts `_adb-tls-pairing` SRV+A endpoints from a raw mDNS DNS-SD packet. */
export function parseMdnsPairingPacket(packet: Buffer, fallbackIp: string): WirelessAdbEndpoint[] {
  return parseMdnsServicePacketDetails(packet, fallbackIp, "_adb-tls-pairing").endpoints;
}

function buildMdnsQuery(serviceName: string, qtype = 12, unicastResponse = false): Buffer {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(1, 4); // QDCOUNT = 1
  const parts = serviceName.replace(/\.$/, "").split(".");
  const qnameParts: Buffer[] = [];
  for (const part of parts) {
    const buf = Buffer.from(part, "utf-8");
    qnameParts.push(Buffer.from([buf.length]), buf);
  }
  qnameParts.push(Buffer.from([0]));
  const tail = Buffer.alloc(4);
  tail.writeUInt16BE(qtype, 0); // 12=PTR, 33=SRV
  tail.writeUInt16BE(unicastResponse ? 0x8001 : 1, 2); // QCLASS IN (+QU bit when requested)
  return Buffer.concat([header, ...qnameParts, tail]);
}

function sendMdnsQueries(socket: Socket, queries: Buffer[], localIps: string[]): void {
  if (localIps.length === 0) {
    for (const q of queries) {
      try {
        socket.send(q, 0, q.length, 5353, "224.0.0.251");
      } catch {
        // Ignore send errors.
      }
    }
    return;
  }
  for (const ip of localIps) {
    try {
      socket.setMulticastInterface(ip);
    } catch {
      // Ignore interface selection failure and still attempt send.
    }
    for (const q of queries) {
      try {
        socket.send(q, 0, q.length, 5353, "224.0.0.251");
      } catch {
        // Ignore send errors.
      }
    }
  }
}

export function generateQrPairingCredentials(): { serviceName: string; password: string; payload: string } {
  const serviceName = `camio-${randomBytes(4).toString("hex")}`;
  const password = String(randomInt(100000, 1000000));
  const payload = `WIFI:T:ADB;S:${serviceName};P:${password};;`;
  return { serviceName, password, payload };
}

function adbPairAsync(ip: string, port: string, code: string): Promise<boolean> {
  if (!ip.trim() || !/^\d{1,5}$/.test(port) || !/^\d{6}$/.test(code)) return Promise.resolve(false);
  return new Promise((resolve) => {
    execFile(resolveExecutable("adb"), ["pair", `${ip}:${port}`, code], { timeout: 12000, encoding: "utf-8", windowsHide: true }, (err, stdout, stderr) => {
      const output = `${stdout ?? ""}${stderr ?? ""}`.toLowerCase();
      resolve(output.includes("success") || output.includes("paired") || (!err && output.length > 0 && !output.includes("failed")));
    });
  });
}

function adbConnectAsync(ip: string, port: string): Promise<boolean> {
  const cleanIp = ip.trim();
  const cleanPort = port.trim();
  if (!cleanIp || !isValidPort(cleanPort)) return Promise.resolve(false);
  return new Promise((resolve) => {
    execFile(resolveExecutable("adb"), ["connect", `${cleanIp}:${cleanPort}`], { timeout: 5000, encoding: "utf-8", windowsHide: true }, (_err, stdout, stderr) => {
      const output = `${stdout ?? ""}${stderr ?? ""}`.toLowerCase();
      const connected = output.includes("connected");
      if (connected) {
        saveLastConnection({ ip: cleanIp, port: cleanPort });
      }
      resolve(connected);
    });
  });
}

async function queryMdnsServiceAsync(serviceType: string, serviceFragment: string, timeoutMs = 1200): Promise<WirelessAdbEndpoint[]> {
  const results = new Map<string, WirelessAdbEndpoint>();
  const localIps = getLocalIpv4Addresses();
  const knownHosts = new Map<string, string>();

  await new Promise<void>((resolve) => {
    let finished = false;
    const ephSock = createSocket({ type: "udp4" });
    let mcastSock: Socket | null = null;
    try {
      mcastSock = createSocket({ type: "udp4", reuseAddr: true });
    } catch {
      mcastSock = null;
    }

    const done = () => {
      if (finished) return;
      finished = true;
      for (const s of [ephSock, mcastSock]) {
        if (!s) continue;
        try {
          s.close();
        } catch {
          // Ignore close errors.
        }
      }
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    const ptrQu = buildMdnsQuery(`${serviceType}.local`, 12, true);
    const ptrQm = buildMdnsQuery(`${serviceType}.local`, 12, false);

    const onMessage = (msg: Buffer, rinfo: { address: string }) => {
      const { endpoints, ptrTargets } = parseMdnsServicePacketDetails(msg, rinfo.address, serviceFragment, knownHosts);
      for (const ep of endpoints) {
        results.set(`${ep.ip}:${ep.port}`, ep);
      }
      if (endpoints.length > 0) {
        clearTimeout(timer);
        done();
        return;
      }
      for (const target of ptrTargets) {
        sendMdnsQueries(ephSock, [buildMdnsQuery(target, 33, true)], localIps);
        if (mcastSock) {
          sendMdnsQueries(mcastSock, [buildMdnsQuery(target, 33, false)], localIps);
        }
      }
    };

    ephSock.on("message", onMessage);
    ephSock.on("error", () => {
      // Keep waiting for multicast socket or timeout.
    });
    ephSock.bind(0, () => {
      sendMdnsQueries(ephSock, [ptrQu, ptrQm], localIps);
    });

    if (mcastSock) {
      const sock5353 = mcastSock;
      sock5353.on("message", onMessage);
      sock5353.on("error", () => {
        if (mcastSock === sock5353) mcastSock = null;
      });
      try {
        sock5353.bind(5353, () => {
          if (localIps.length === 0) {
            try {
              sock5353.addMembership("224.0.0.251");
            } catch {
              // Ignore multicast join errors.
            }
          } else {
            for (const ip of localIps) {
              try {
                sock5353.addMembership("224.0.0.251", ip);
              } catch {
                // Ignore per-interface join errors.
              }
            }
          }
          sendMdnsQueries(sock5353, [ptrQm], localIps);
        });
      } catch {
        mcastSock = null;
      }
    }
  });

  if (results.size === 0) {
    try {
      const browse = spawnSync("avahi-browse", ["-trp", serviceType], {
        timeout: 1500,
        encoding: "utf-8",
        windowsHide: true,
      });
      for (const ep of parseAvahiResolvedLines(browse.stdout ?? "")) {
        results.set(`${ep.ip}:${ep.port}`, ep);
      }
    } catch {
      // Ignore missing avahi-browse.
    }
  }

  try {
    const mdnsOut = spawnSync(resolveExecutable("adb"), ["mdns", "services"], {
      timeout: 1500,
      encoding: "utf-8",
      windowsHide: true,
    });
    for (const ep of parseAdbMdnsServicesOutput(mdnsOut.stdout ?? "", serviceType)) {
      results.set(`${ep.ip}:${ep.port}`, ep);
    }
  } catch {
    // Ignore adb mdns errors.
  }

  return [...results.values()];
}

interface ActiveQrSession {
  sessionId: string;
  serviceName: string;
  password: string;
  status: QrPairingStatus;
  tried: Set<string>;
  queriedSrv: Set<string>;
  knownHosts: Map<string, string>;
  pairingInFlight: boolean;
  avahiChild: ChildProcess | null;
  udpSocket: Socket | null;
  ephemeralSocket: Socket | null;
  udpBound: boolean;
  ephemeralBound: boolean;
  pollTimer: ReturnType<typeof setInterval> | null;
  hintTimer: ReturnType<typeof setTimeout> | null;
  timeoutTimer: ReturnType<typeof setTimeout> | null;
}

let activeQrSession: ActiveQrSession | null = null;

function cleanupQrSessionResources(session: ActiveQrSession): void {
  if (session.pollTimer) {
    clearInterval(session.pollTimer);
    session.pollTimer = null;
  }
  if (session.hintTimer) {
    clearTimeout(session.hintTimer);
    session.hintTimer = null;
  }
  if (session.timeoutTimer) {
    clearTimeout(session.timeoutTimer);
    session.timeoutTimer = null;
  }
  if (session.avahiChild) {
    try {
      session.avahiChild.kill("SIGTERM");
    } catch {
      // Ignore exit races.
    }
    session.avahiChild = null;
  }
  for (const sock of [session.udpSocket, session.ephemeralSocket]) {
    if (sock) {
      try {
        sock.close();
      } catch {
        // Ignore already closed socket.
      }
    }
  }
  session.udpSocket = null;
  session.ephemeralSocket = null;
}

async function connectPairedDeviceIpAsync(ip: string): Promise<string | null> {
  try {
    const candidates = await queryMdnsServiceAsync("_adb-tls-connect._tcp", "_adb-tls-connect", 1200);
    const matching = candidates.filter((c) => c.ip === ip);
    for (const ep of matching.length > 0 ? matching : candidates) {
      if (await adbConnectAsync(ep.ip, ep.port)) {
        return `${ep.ip}:${ep.port}`;
      }
    }
  } catch {
    // Ignore connect probe errors.
  }
  return null;
}

async function handleQrEndpointCandidates(session: ActiveQrSession, endpoints: WirelessAdbEndpoint[]): Promise<void> {
  if (activeQrSession !== session || session.pairingInFlight) return;
  if (session.status.phase !== "waiting") return;

  const sorted = [...endpoints].sort((a, b) => {
    const aMatch = a.instance?.includes(session.serviceName) ? 0 : 1;
    const bMatch = b.instance?.includes(session.serviceName) ? 0 : 1;
    return aMatch - bMatch;
  });

  for (const ep of sorted) {
    if (activeQrSession !== session) return;
    const key = `${ep.ip}:${ep.port}`;
    if (session.tried.has(key)) continue;
    session.tried.add(key);

    session.pairingInFlight = true;
    session.status = {
      ...session.status,
      phase: "pairing",
      deviceIp: ep.ip,
      message: `Pairing with ${ep.ip}:${ep.port}...`,
    };

    const paired = await adbPairAsync(ep.ip, ep.port, session.password);
    session.pairingInFlight = false;
    if (activeQrSession !== session) return;

    if (paired) {
      cleanupQrSessionResources(session);
      session.status = {
        ...session.status,
        phase: "paired",
        deviceIp: ep.ip,
        message: `Paired with ${ep.ip}! Connecting wirelessly...`,
      };

      for (let attempt = 0; attempt < 5; attempt += 1) {
        if (activeQrSession !== session) return;
        const serial = await connectPairedDeviceIpAsync(ep.ip);
        if (serial) {
          session.status = {
            ...session.status,
            phase: "connected",
            deviceIp: ep.ip,
            connectedSerial: serial,
            message: `Paired & connected (${serial})`,
          };
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 600));
      }

      session.status = {
        ...session.status,
        phase: "paired",
        deviceIp: ep.ip,
        message: `Paired with ${ep.ip}! Click Connect if not auto-connected.`,
      };
      return;
    }

    session.status = {
      ...session.status,
      phase: "waiting",
      message: "Scan with Phone → Developer options → Wireless debugging → Pair device with QR code",
    };
  }
}

export async function startQrPairing(): Promise<QrPairingStatus> {
  cancelQrPairing();

  const { serviceName, password, payload } = generateQrPairingCredentials();
  const qrDataUrl = await QRCode.toDataURL(payload, {
    width: 220,
    margin: 2,
    color: { dark: "#09090b", light: "#ffffff" },
  });

  const sessionId = randomBytes(6).toString("hex");
  const session: ActiveQrSession = {
    sessionId,
    serviceName,
    password,
    status: {
      sessionId,
      phase: "waiting",
      qrDataUrl,
      payload,
      message: "Scan with Phone → Developer options → Wireless debugging → Pair device with QR code",
    },
    tried: new Set<string>(),
    queriedSrv: new Set<string>(),
    knownHosts: new Map<string, string>(),
    pairingInFlight: false,
    avahiChild: null,
    udpSocket: null,
    ephemeralSocket: null,
    udpBound: false,
    ephemeralBound: false,
    pollTimer: null,
    hintTimer: null,
    timeoutTimer: null,
  };
  activeQrSession = session;

  const localIps = getLocalIpv4Addresses();
  const ptrQu = buildMdnsQuery("_adb-tls-pairing._tcp.local", 12, true);
  const ptrQm = buildMdnsQuery("_adb-tls-pairing._tcp.local", 12, false);
  const srvName = `${serviceName}._adb-tls-pairing._tcp.local`;
  const srvQu = buildMdnsQuery(srvName, 33, true);
  const srvQm = buildMdnsQuery(srvName, 33, false);

  const sendAllPairingQueries = () => {
    if (activeQrSession !== session || session.status.phase !== "waiting") return;
    if (session.ephemeralSocket && session.ephemeralBound) {
      sendMdnsQueries(session.ephemeralSocket, [ptrQu, srvQu, ptrQm, srvQm], localIps);
    }
    if (session.udpSocket && session.udpBound) {
      sendMdnsQueries(session.udpSocket, [ptrQm, srvQm], localIps);
    }
  };

  const sendTargetedSrvQueries = (target: string) => {
    const qQu = buildMdnsQuery(target, 33, true);
    const qQm = buildMdnsQuery(target, 33, false);
    if (session.ephemeralSocket && session.ephemeralBound) {
      sendMdnsQueries(session.ephemeralSocket, [qQu, qQm], localIps);
    }
    if (session.udpSocket && session.udpBound) {
      sendMdnsQueries(session.udpSocket, [qQm], localIps);
    }
  };

  const handlePacket = (msg: Buffer, fallbackIp: string) => {
    const { endpoints, ptrTargets } = parseMdnsServicePacketDetails(
      msg,
      fallbackIp,
      "_adb-tls-pairing",
      session.knownHosts,
    );
    if (endpoints.length > 0) {
      void handleQrEndpointCandidates(session, endpoints);
    }
    for (const target of ptrTargets) {
      if (!session.queriedSrv.has(target)) {
        session.queriedSrv.add(target);
        sendTargetedSrvQueries(target);
      }
    }
  };

  // 1. Ephemeral UDP mDNS socket (receives unicast RFC 6762 replies directly without Avahi stealing port 5353).
  try {
    const eph = createSocket({ type: "udp4" });
    session.ephemeralSocket = eph;
    eph.on("message", (msg, rinfo) => handlePacket(msg, rinfo.address));
    eph.on("error", () => {
      if (session.ephemeralSocket === eph) {
        session.ephemeralSocket = null;
        session.ephemeralBound = false;
      }
    });
    eph.bind(0, () => {
      session.ephemeralBound = true;
      sendAllPairingQueries();
    });
  } catch {
    // Ignore ephemeral socket failure.
  }

  // 2. Multicast listener & querier on 5353 across all IPv4 interfaces (catches and triggers multicast responses).
  try {
    const socket = createSocket({ type: "udp4", reuseAddr: true });
    session.udpSocket = socket;
    socket.on("message", (msg, rinfo) => handlePacket(msg, rinfo.address));
    socket.on("error", () => {
      if (session.udpSocket === socket) {
        session.udpSocket = null;
        session.udpBound = false;
      }
    });
    socket.bind(5353, () => {
      session.udpBound = true;
      if (localIps.length === 0) {
        try {
          socket.addMembership("224.0.0.251");
        } catch {
          // Ignore multicast join errors.
        }
      } else {
        for (const ip of localIps) {
          try {
            socket.addMembership("224.0.0.251", ip);
          } catch {
            // Ignore per-interface join errors.
          }
        }
      }
      sendAllPairingQueries();
    });
  } catch {
    // Ignore UDP 5353 bind errors.
  }

  // 3. Live avahi-browse listener (Linux). Even if Avahi's resolver times out, `+;` triggers direct SRV query!
  try {
    const child = spawn("avahi-browse", ["-rp", "_adb-tls-pairing._tcp"], {
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    session.avahiChild = child;
    let buf = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf-8");
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? "";
      const chunkText = lines.join("\n");
      const eps = parseMdnsAdbPairingServices(chunkText);
      if (eps.length > 0) void handleQrEndpointCandidates(session, eps);

      for (const line of lines) {
        if (!line.startsWith("+;")) continue;
        const instance = line.split(";")[3]?.trim();
        if (instance) {
          sendTargetedSrvQueries(`${instance}._adb-tls-pairing._tcp.local`);
        }
      }
    });
    child.on("error", () => {
      if (session.avahiChild === child) session.avahiChild = null;
    });
  } catch {
    // Fallback listeners above handle environments without avahi-browse.
  }

  // 4. Periodic non-blocking query + `adb mdns services` fallback.
  session.pollTimer = setInterval(() => {
    if (activeQrSession !== session || session.status.phase !== "waiting") return;
    sendAllPairingQueries();
    execFile(resolveExecutable("adb"), ["mdns", "services"], { timeout: 1500, encoding: "utf-8", windowsHide: true }, (_err, stdout) => {
      if (activeQrSession !== session || session.status.phase !== "waiting") return;
      const eps = parseAdbMdnsServicesOutput(stdout ?? "", "_adb-tls-pairing._tcp");
      if (eps.length > 0) void handleQrEndpointCandidates(session, eps);
    });
  }, 1500);

  session.hintTimer = setTimeout(() => {
    if (activeQrSession !== session || session.status.phase !== "waiting") return;
    session.status = {
      ...session.status,
      message:
        process.platform === "linux"
          ? "Still waiting for phone... If stuck, allow mDNS through firewall (sudo ufw allow 5353/udp) and keep phone on the same Wi-Fi."
          : "Still waiting for phone... Ensure phone and PC are on the same Wi-Fi (no AP isolation) and keep the screen awake.",
    };
  }, 15000);

  session.timeoutTimer = setTimeout(() => {
    if (activeQrSession !== session) return;
    if (session.status.phase === "waiting") {
      cleanupQrSessionResources(session);
      session.status = {
        ...session.status,
        phase: "error",
        message:
          process.platform === "linux"
            ? "QR pairing timed out. Allow mDNS (sudo ufw allow 5353/udp), ensure phone & PC are on the same Wi-Fi, or use Pair with pairing code."
            : "QR pairing timed out. Ensure phone & PC are on the same Wi-Fi (no AP isolation), keep the screen awake, or use Pair with pairing code.",
      };
    }
  }, 120000);

  return { ...session.status };
}

export function getQrPairingStatus(): QrPairingStatus {
  if (!activeQrSession) {
    return { sessionId: null, phase: "idle", message: "" };
  }
  return { ...activeQrSession.status };
}

export function cancelQrPairing(): QrPairingStatus {
  if (!activeQrSession) {
    return { sessionId: null, phase: "cancelled", message: "" };
  }
  const session = activeQrSession;
  cleanupQrSessionResources(session);
  activeQrSession = null;
  return {
    sessionId: session.sessionId,
    phase: "cancelled",
    message: "QR pairing cancelled",
  };
}

/** Discovers paired wireless ADB devices via mDNS and connects if none are currently attached. */
export async function autoConnectWirelessDevicesAsync(): Promise<string[]> {
  try {
    const adbPath = resolveExecutable("adb");
    const current = await new Promise<{ status: number | null; stdout: string }>((resolve) => {
      execFile(adbPath, ["devices", "-l"], { timeout: 4000, encoding: "utf-8", windowsHide: true }, (err, stdout) => {
        resolve({ status: err ? 1 : 0, stdout: stdout ?? "" });
      });
    });
    const active = current.status === 0 ? parseAdbDevices(current.stdout).filter((d) => d.state === "device") : [];
    if (active.length > 0) return [];

    const endpoints = await queryMdnsServiceAsync("_adb-tls-connect._tcp", "_adb-tls-connect", 1200);
    const connected: string[] = [];
    for (const { ip, port } of endpoints) {
      if (await adbConnectAsync(ip, port)) {
        connected.push(`${ip}:${port}`);
      }
    }
    return connected;
  } catch {
    return [];
  }
}

/** Synchronous wrapper for CLI callers. */
export function autoConnectWirelessDevices(): string[] {
  try {
    const adbPath = resolveExecutable("adb");
    const current = spawnSync(adbPath, ["devices", "-l"], {
      timeout: 5000,
      encoding: "utf-8",
      windowsHide: true,
    });
    const active = current.status === 0 ? parseAdbDevices(current.stdout).filter((d) => d.state === "device") : [];
    if (active.length > 0) return [];

    const browse = spawnSync("avahi-browse", ["-trp", "_adb-tls-connect._tcp"], {
      timeout: 1800,
      encoding: "utf-8",
      windowsHide: true,
    });
    const raw = browse.stdout ?? "";
    const connected: string[] = [];
    for (const { ip, port } of parseMdnsAdbConnectServices(raw)) {
      if (adbConnect(ip, port)) {
        connected.push(`${ip}:${port}`);
      }
    }
    return connected;
  } catch {
    return [];
  }
}

export function buildScrcpyCommand(
  options: StartStreamOptions,
  platform: NodeJS.Platform = process.platform,
  v4l2Device: string = findV4l2LoopbackDevice(),
): ScrcpyCommandResult {
  if (!options.cameraId.trim()) return { success: false, error: "Select a camera" };
  if (!/^\d+x\d+$/.test(options.resolution)) return { success: false, error: "Invalid resolution" };
  const [resWidthText, resHeightText] = options.resolution.split("x");
  const resWidth = Number(resWidthText);
  const resHeight = Number(resHeightText);
  if (!Number.isFinite(resWidth) || !Number.isFinite(resHeight) || resWidth < 16 || resHeight < 16) {
    return { success: false, error: "Invalid resolution" };
  }
  if (!/^\d+(\.\d+)?$/.test(options.fps) || Number(options.fps) <= 0) {
    return { success: false, error: "Invalid frame rate" };
  }
  if (options.captureFps !== undefined && (!/^\d+(\.\d+)?$/.test(options.captureFps) || Number(options.captureFps) <= 0)) {
    return { success: false, error: "Invalid capture frame rate" };
  }

  const quality = options.quality ?? "high";
  const cameraFps = options.captureFps ?? options.fps;
  const videoCodec = options.videoCodec ?? "h264";
  const isUhd = resWidth * resHeight > 2560 * 1440;
  const encoderFps = Math.max(1, Math.round(Number(cameraFps)));
  const args = [
    "--video-source=camera",
    `--camera-id=${options.cameraId}`,
    `--camera-size=${options.resolution}`,
    `--camera-fps=${cameraFps}`,
    ...(options.captureFps && options.captureFps !== options.fps ? [`--max-fps=${options.fps}`] : []),
    ...(options.highSpeed ? ["--camera-high-speed"] : []),
    `--video-bit-rate=${VIDEO_QUALITY_BITRATES[quality]}`,
    `--video-codec=${videoCodec}`,
    ...(isUhd ? [`--video-codec-options=frame-rate=${encoderFps}`] : []),
    "--no-audio",
  ];

  let output: "obs" | "v4l2";
  let outputDevice: string;
  if (platform === "linux") {
    output = "v4l2";
    outputDevice = v4l2Device;
    args.push(`--v4l2-sink=${v4l2Device}`, "--no-window");
  } else {
    output = "obs";
    outputDevice = "OBS Virtual Camera";
    args.push(`--window-title=${WINDOWS_CAPTURE_TITLE}`, "--window-borderless");
  }

  if (options.serial) args.push(`--serial=${options.serial}`);

  const zoom = options.zoom ?? "1x";
  const factor = parseZoomFactor(zoom) ?? 1;
  if (factor > 1) {
    const [widthText, heightText] = options.resolution.split("x");
    const width = Number(widthText);
    const height = Number(heightText);
    const cropWidth = Math.floor(width / factor);
    const cropHeight = Math.floor(height / factor);
    const cropX = Math.floor((width - cropWidth) / 2);
    const cropY = Math.floor((height - cropHeight) / 2);
    args.push(`--crop=${cropWidth}:${cropHeight}:${cropX}:${cropY}`);
  }

  const rotation = options.rotation ?? "0";
  const mirror = options.mirror ?? "off";
  if (mirror === "on" || rotation !== "0") {
    args.push(`--capture-orientation=${mirror === "on" ? `flip${rotation}` : rotation}`);
  }

  return { success: true, args, output, outputDevice };
}

export function isStartupReadyLog(log: string, platform: NodeJS.Platform): boolean {
  if (platform === "win32") return /INFO:\s+Texture:\s+\d+x\d+/i.test(log);
  if (platform === "linux") return /INFO:.*V4L2.*sink/i.test(log);
  return false;
}

export function shouldAcceptStartupTimeout(exitCode: number | null, killed: boolean): boolean {
  return exitCode === null && !killed;
}

function waitForStartup(child: ChildProcess, logPath: string, timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout;
    let poller: NodeJS.Timeout;
    const finish = (error: string | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(poller);
      resolve(error);
    };
    poller = setInterval(() => {
      try {
        const log = readFileSync(logPath, "utf-8");
        const lower = log.toLowerCase();
        if (lower.includes("capture/encoding error") || lower.includes("illegalstateexception") || lower.includes("camera capture failed")) {
          finish("The phone video encoder failed at this resolution/FPS. Check the log for details.");
          return;
        }
        if (isStartupReadyLog(log, process.platform)) finish(null);
      } catch {
        // The log may not be readable until scrcpy initializes it.
      }
    }, 100);
    timer = setTimeout(() => {
      const error = shouldAcceptStartupTimeout(child.exitCode, child.killed)
        ? null
        : "scrcpy stopped before startup completed. Check the log for details.";
      finish(error);
    }, timeoutMs);
    child.once("error", (error) => finish(`Could not start scrcpy: ${error.message}`));
    child.once("exit", (code, signal) => {
      finish(`scrcpy exited during startup (${signal || `code ${code ?? "unknown"}`}). Check the log for details.`);
    });
  });
}

const PROTECTED_CAMERA_PACKAGES = new Set([
  "android",
  "media.camera",
  "com.android.systemui",
  "com.android.server.telecom",
  "com.google.android.gms",
  "com.genymobile.scrcpy",
]);

/** Returns true when scrcpy startup logs indicate the phone camera is held by another app. */
export function isCameraInUseError(log: string): boolean {
  const normalized = log.toLowerCase();
  return (
    (normalized.includes("camera") &&
      (normalized.includes("in use") || normalized.includes("busy") || normalized.includes("already in use"))) ||
    normalized.includes("camera_in_use") ||
    normalized.includes("max_cameras_in_use")
  );
}

const PROTECTED_CAMERA_PACKAGE_PREFIXES = ["android.hardware.", "android.media.", "android.os.", "java."];

function isSelectableCameraPackage(pkg: string): boolean {
  if (PROTECTED_CAMERA_PACKAGES.has(pkg)) return false;
  return !PROTECTED_CAMERA_PACKAGE_PREFIXES.some((prefix) => pkg.startsWith(prefix));
}

/** Extracts active Android camera client package names from `adb shell dumpsys media.camera`. */
export function parseActiveCameraPackages(dumpsysOutput: string): string[] {
  const active = new Set<string>();
  const lines = dumpsysOutput.split(/\r?\n/);

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^(event log|recent camera|camera traces|historical)/i.test(trimmed)) break;
    if (!/(package\s*name|client\s*package|^client(\[\d+\])?\s*:)/i.test(trimmed)) continue;
    const match = trimmed.match(/\b([a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z0-9_]+)+)\b/);
    if (match && isSelectableCameraPackage(match[1])) {
      active.add(match[1]);
    }
  }

  if (active.size > 0) return [...active];

  // Fallback: check unmatched CONNECT events in the camera service event log.
  const openClients = new Set<string>();
  for (const line of lines) {
    const connectMatch = line.match(/\bCONNECT\b.*\bpackage\s+([a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z0-9_]+)+)/i);
    if (connectMatch && isSelectableCameraPackage(connectMatch[1])) {
      openClients.add(connectMatch[1]);
      continue;
    }
    const disconnectMatch = line.match(/\bDISCONNECT\b.*\bpackage\s+([a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z0-9_]+)+)/i);
    if (disconnectMatch) {
      openClients.delete(disconnectMatch[1]);
    }
  }
  return [...openClients];
}

export function describeStartupFailure(log: string, fallback: string): string {
  const normalized = log.toLowerCase();
  if (normalized.includes("unauthorized")) {
    return "Android device is unauthorized. Unlock your phone and tap 'Allow USB debugging' on the prompt, then try again.";
  }
  if (normalized.includes("device offline") || normalized.includes("adb server") && normalized.includes("offline")) {
    return "Android device is offline. Reconnect the USB cable or toggle Wireless debugging off and on, then try again.";
  }
  if (normalized.includes("device not found") || normalized.includes("no devices/emulators found")) {
    return "Phone disconnected during startup. Check the USB cable or Wi-Fi connection and click Refresh Devices.";
  }
  if (isCameraInUseError(log)) {
    return "The selected phone camera is already in use by another app. Close any camera or video-call app on your phone (or switch lenses) and try again.";
  }
  if (normalized.includes("camera") && (normalized.includes("not found") || normalized.includes("invalid camera") || normalized.includes("no camera"))) {
    return "The selected phone camera is unavailable. Click 'Detect Cameras' to refresh the camera list.";
  }
  if (normalized.includes("failed to produce frames")) {
    return "The phone camera failed to produce video frames. Try lowering the resolution (e.g. 1280x720), switching to 30 fps, or toggling Wireless debugging.";
  }
  if (normalized.includes("high speed") || normalized.includes("high-speed")) {
    return "High-speed mode is not supported for this camera or resolution. Disable High-Speed mode or choose a supported FPS/resolution.";
  }
  if (normalized.includes("capture/encoding error") || normalized.includes("illegalstateexception") || normalized.includes("camera capture failed")) {
    return "The phone video encoder failed at this resolution/FPS (some phones cannot encode 4K H.264 over Camera2). Try 1920x1080 or 2560x1440 at 30 fps, or switch camera lenses.";
  }
  if (normalized.includes("encoder") && (normalized.includes("failed") || normalized.includes("error"))) {
    return "The phone could not start its video encoder. Try 1280x720 at 30 fps or switch to another camera lens.";
  }
  if (normalized.includes("video encoding error")) {
    return "The phone video encoder failed for this camera/resolution. Try 1280x720 at 30 fps or switch to another lens.";
  }
  if (normalized.includes("v4l2") && (normalized.includes("busy") || normalized.includes("permission denied") || normalized.includes("could not open"))) {
    return "Virtual webcam device is busy or inaccessible. Close apps using Camio (OBS, Zoom, browser) or reload v4l2loopback, then try again.";
  }
  if (normalized.includes("address already in use") || (normalized.includes("adb") && normalized.includes("forward") && normalized.includes("error"))) {
    return "ADB port forwarding failed. Disconnect stale wireless/USB sessions or restart ADB, then try again.";
  }
  const detail = log.split(/\r?\n/).reverse().find((line) => /error|failed|fatal|permission denied/i.test(line));
  if (detail) return `${fallback}: ${detail.trim().slice(0, 300)}`;
  return fallback;
}

let activeFxProcess: ChildProcess | null = null;

function getFxPaths() {
  const paths = getStatePaths();
  return {
    binary: join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "camio-fx"),
    devBinary: join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "camio-fx"),
    pid: join(paths.directory, "fx.pid"),
    config: join(paths.directory, "fx.conf"),
    log: join(paths.directory, "fx.log"),
    previewSock: join(paths.directory, "fx-preview.sock"),
    stats: join(paths.directory, "fx.stats"),
  };
}

export function getFxStats(): { fps: number; dropped: number } | null {
  const fx = getFxPaths();
  if (!existsSync(fx.stats)) return null;
  try {
    const text = readFileSync(fx.stats, "utf-8");
    const fpsMatch = text.match(/fps=([\d.]+)/);
    const droppedMatch = text.match(/dropped=(\d+)/);
    if (!fpsMatch) return null;
    const fps = Number.parseFloat(fpsMatch[1]);
    const dropped = droppedMatch ? Number.parseInt(droppedMatch[1], 10) : 0;
    if (!Number.isFinite(fps)) return null;
    return { fps, dropped: Number.isFinite(dropped) ? dropped : 0 };
  } catch {
    return null;
  }
}

export function getFxPreviewSocketPath(): string {
  return getFxPaths().previewSock;
}

function resolveFxBinary(): string | null {
  if (process.platform !== "linux") return null;
  const fx = getFxPaths();
  if (existsSync(fx.binary)) return fx.binary;
  if (existsSync(fx.devBinary)) return fx.devBinary;
  const cwdBin = join(process.cwd(), "bin", "camio-fx");
  return existsSync(cwdBin) ? cwdBin : null;
}

function readStoredFxPid(): number | null {
  if (activeFxProcess?.pid && activeFxProcess.exitCode === null && !activeFxProcess.killed) {
    return activeFxProcess.pid;
  }
  const fx = getFxPaths();
  if (!existsSync(fx.pid)) return null;
  try {
    const pid = Number.parseInt(readFileSync(fx.pid, "utf-8").trim(), 10);
    if (Number.isInteger(pid) && pid > 0 && isProcessAlive(pid)) return pid;
  } catch {
    // Ignore stale pid file.
  }
  removeFile(fx.pid);
  return null;
}

function sanitizeOverlayText(text: string | undefined): string {
  return (text ?? "").replace(/[\r\n=]/g, " ").trim().slice(0, 48);
}

function resolveMergedFxEffects(effects: LiveEffectsOptions, current: Record<string, string>) {
  const zoom = effects.zoom ?? current.zoom ?? "1x";
  const factor = parseZoomFactor(zoom) ?? 1;
  const panX = effects.panX ?? (Number.parseFloat(current.pan_x ?? "0") || 0);
  const panY = effects.panY ?? (Number.parseFloat(current.pan_y ?? "0") || 0);
  const mirror = effects.mirror ?? (current.mirror === "on" ? "on" : "off");
  const rotation = effects.rotation ?? (rotations.has(current.rotation ?? "") ? (current.rotation as Rotation) : "0");
  const brightness = effects.brightness ?? (Number.parseFloat(current.brightness ?? "0") || 0);
  const contrast = effects.contrast ?? (Number.parseFloat(current.contrast ?? "1") || 1);
  const saturation = effects.saturation ?? (Number.parseFloat(current.saturation ?? "1") || 1);
  const toneBoost = effects.toneBoost ?? (Number.parseFloat(current.tone_boost ?? "0") || 0);
  const temperature = effects.temperature ?? (Number.parseFloat(current.temperature ?? "0") || 0);
  const tint = effects.tint ?? (Number.parseFloat(current.tint ?? "0") || 0);
  const gamma = effects.gamma ?? (Number.parseFloat(current.gamma ?? "1") || 1);
  const sharpness = effects.sharpness ?? (Number.parseFloat(current.sharpness ?? "0") || 0);
  const lut = (effects.lut ?? (lutPresets.has(current.lut ?? "") ? (current.lut as LutPreset) : "none"));
  const lutStrength = effects.lutStrength ?? (Number.parseFloat(current.lut_strength ?? "1") || 1);
  const privacy = effects.privacy ?? (current.privacy === "1");
  const bokeh = effects.bokeh ?? (Number.parseFloat(current.bokeh ?? "0") || 0);
  const spotlight = effects.spotlight ?? (Number.parseFloat(current.spotlight ?? "0") || 0);
  const faceX = effects.faceX ?? (Number.parseFloat(current.face_x ?? "0") || 0);
  const faceY = effects.faceY ?? (Number.parseFloat(current.face_y ?? "0") || 0);
  const overlayMode = (effects.overlayMode ?? (overlayModes.has(current.overlay_mode ?? "") ? (current.overlay_mode as OverlayMode) : "none"));
  const overlayText = sanitizeOverlayText(effects.overlayText ?? current.overlay_text);
  const aspectRatio = (effects.aspectRatio ?? (aspectRatios.has(current.aspect_ratio ?? "") ? (current.aspect_ratio as AspectRatioMode) : "16:9"));
  return {
    zoom,
    factor,
    panX,
    panY,
    mirror,
    rotation,
    brightness,
    contrast,
    saturation,
    toneBoost,
    temperature,
    tint,
    gamma,
    sharpness,
    lut,
    lutStrength,
    privacy,
    bokeh,
    spotlight,
    faceX,
    faceY,
    overlayMode,
    overlayText,
    aspectRatio,
  };
}

function writeFxConfig(effects: LiveEffectsOptions, resolution?: string): void {
  const paths = getStatePaths();
  const fx = getFxPaths();
  mkdirSync(paths.directory, { recursive: true });
  const current = getCurrentConfig();
  const m = resolveMergedFxEffects(effects, current);
  const resText = resolution ?? current.res ?? "";
  const resMatch = resText.match(/^(\d+)x(\d+)$/);
  const inWidthLine = resMatch ? `in_width=${resMatch[1]}` : "";
  const inHeightLine = resMatch ? `in_height=${resMatch[2]}` : "";

  writeFileSync(fx.config, [
    `zoom=${m.factor.toFixed(2)}`,
    `pan_x=${m.panX.toFixed(3)}`,
    `pan_y=${m.panY.toFixed(3)}`,
    `mirror=${m.mirror === "on" ? "1" : "0"}`,
    `rotation=${m.rotation}`,
    `brightness=${m.brightness.toFixed(1)}`,
    `contrast=${m.contrast.toFixed(2)}`,
    `saturation=${m.saturation.toFixed(2)}`,
    `tone_boost=${m.toneBoost.toFixed(2)}`,
    `temperature=${m.temperature.toFixed(1)}`,
    `tint=${m.tint.toFixed(1)}`,
    `gamma=${m.gamma.toFixed(2)}`,
    `sharpness=${m.sharpness.toFixed(2)}`,
    `lut=${m.lut}`,
    `lut_strength=${m.lutStrength.toFixed(2)}`,
    `privacy=${m.privacy ? "1" : "0"}`,
    `bokeh=${m.bokeh.toFixed(2)}`,
    `spotlight=${m.spotlight.toFixed(2)}`,
    `face_x=${m.faceX.toFixed(3)}`,
    `face_y=${m.faceY.toFixed(3)}`,
    `overlay_mode=${m.overlayMode}`,
    `overlay_text=${m.overlayText}`,
    `aspect_ratio=${m.aspectRatio}`,
    ...(inWidthLine ? [inWidthLine, inHeightLine] : []),
    "",
  ].join("\n"));
}

function signalFxReleaseInput(): void {
  const pid = readStoredFxPid();
  if (!pid) return;
  try {
    process.kill(pid, "SIGUSR1");
  } catch {
    // Ignore if already exited.
  }
}

function signalFxResumeInput(): void {
  const pid = readStoredFxPid();
  if (!pid) return;
  try {
    process.kill(pid, "SIGUSR2");
  } catch {
    // Ignore if already exited.
  }
}

export function stopFxProcess(): void {
  const fx = getFxPaths();
  const pid = readStoredFxPid();
  activeFxProcess = null;
  removeFile(fx.pid);
  removeFile(fx.previewSock);
  removeFile(fx.stats);
  if (!pid) return;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    // Ignore if already exited.
  }
}

async function ensureFxProcess(rawDevice: string, outDevice: string, resolution: string, options: LiveEffectsOptions): Promise<boolean> {
  const bin = resolveFxBinary();
  if (!bin) return false;

  const fx = getFxPaths();
  mkdirSync(getStatePaths().directory, { recursive: true });
  writeFxConfig(options, resolution);

  const existingPid = readStoredFxPid();
  if (existingPid) {
    signalFxReleaseInput();
    return true;
  }

  const outDevices = findAllOutputV4l2LoopbackDevices();
  const outSpec = outDevices.length > 0 ? outDevices.join(",") : outDevice;
  const [widthText, heightText] = resolution.split("x");
  const logFd = openSync(fx.log, "w");
  let child: ChildProcess;
  try {
    child = spawn(bin, [rawDevice, outSpec, widthText, heightText, fx.config, fx.previewSock, fx.stats], {
      detached: true,
      stdio: ["ignore", logFd, logFd],
    });
  } catch {
    closeSync(logFd);
    return false;
  }
  closeSync(logFd);

  if (!child.pid) return false;
  activeFxProcess = child;
  child.unref();
  writeFileSync(fx.pid, String(child.pid));
  child.once("exit", () => {
    if (activeFxProcess === child) {
      activeFxProcess = null;
    }
    removeFile(fx.pid);
  });

  await new Promise((resolve) => setTimeout(resolve, 120));
  return isProcessAlive(child.pid);
}

/** Updates zoom, mirror, rotation, and image tuning in real time without restarting scrcpy when the FX pipeline is active. */
export function updateLiveEffects(effects: LiveEffectsOptions): { success: boolean; mode: "realtime" | "inactive"; error?: string } {
  if (!isLiveEffectsOptions(effects)) {
    return { success: false, mode: "inactive", error: "Invalid effect options" };
  }
  const paths = getStatePaths();
  const current = getCurrentConfig();
  const m = resolveMergedFxEffects(effects, current);

  writeFxConfig(effects);

  if (existsSync(paths.config)) {
    const updated = {
      ...current,
      zoom: m.zoom,
      pan_x: m.panX.toFixed(3),
      pan_y: m.panY.toFixed(3),
      mirror: m.mirror,
      rotation: m.rotation,
      brightness: m.brightness.toFixed(1),
      contrast: m.contrast.toFixed(2),
      saturation: m.saturation.toFixed(2),
      tone_boost: m.toneBoost.toFixed(2),
      temperature: m.temperature.toFixed(1),
      tint: m.tint.toFixed(1),
      gamma: m.gamma.toFixed(2),
      sharpness: m.sharpness.toFixed(2),
      lut: m.lut,
      lut_strength: m.lutStrength.toFixed(2),
      privacy: m.privacy ? "1" : "0",
      bokeh: m.bokeh.toFixed(2),
      spotlight: m.spotlight.toFixed(2),
      face_x: m.faceX.toFixed(3),
      face_y: m.faceY.toFixed(3),
      overlay_mode: m.overlayMode,
      overlay_text: m.overlayText,
      aspect_ratio: m.aspectRatio,
    };
    writeFileSync(
      paths.config,
      Object.entries(updated).map(([k, v]) => `${k}=${v}`).join("\n") + "\n",
    );
  }

  return { success: true, mode: readStoredFxPid() ? "realtime" : "inactive" };
}

let activeControlPort: number | null = null;
let activeControlSerial: string | undefined;

function resolveCustomScrcpyServer(): string | null {
  const candidates = [
    join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "scrcpy-server"),
    join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "scrcpy-server"),
    join(process.cwd(), "bin", "scrcpy-server"),
  ];
  return candidates.find((p) => existsSync(p)) ?? null;
}

function getScrcpySpawnEnv(): NodeJS.ProcessEnv {
  const customServer = resolveCustomScrcpyServer();
  return customServer ? { ...process.env, SCRCPY_SERVER_PATH: customServer } : process.env;
}

function clearControlForward(): void {
  if (activeControlPort !== null) {
    try {
      const args = activeControlSerial
        ? ["-s", activeControlSerial, "forward", "--remove", `tcp:${activeControlPort}`]
        : ["forward", "--remove", `tcp:${activeControlPort}`];
      spawnSync(resolveExecutable("adb"), args, { timeout: 2000, windowsHide: true });
    } catch {
      // Ignore cleanup errors.
    }
    activeControlPort = null;
  }
  activeControlSerial = undefined;
}

function parseControlSocketFromLog(logText: string): string | null {
  const match = logText.match(/(?:Camio|PopDroidCam) control socket:\s*([A-Za-z0-9_.-]+)/);
  return match ? match[1] : null;
}

async function ensureControlPort(): Promise<number | null> {
  if (!isRunning()) {
    clearControlForward();
    return null;
  }
  if (activeControlPort !== null) return activeControlPort;

  const paths = getStatePaths();
  let socketName: string | null = null;
  for (let i = 0; i < 15; i += 1) {
    if (existsSync(paths.log)) {
      socketName = parseControlSocketFromLog(readFileSync(paths.log, "utf-8"));
      if (socketName) break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!socketName) return null;

  const current = getCurrentConfig();
  const serial = current.serial || activeControlSerial;
  const adbArgs = [
    ...(serial ? ["-s", serial] : []),
    "forward",
    "tcp:0",
    `localabstract:${socketName}`,
  ];
  const fwd = spawnSync(resolveExecutable("adb"), adbArgs, {
    timeout: 5000,
    encoding: "utf-8",
    windowsHide: true,
  });
  if (fwd.status !== 0) return null;
  const port = Number.parseInt((fwd.stdout ?? "").trim(), 10);
  if (!Number.isInteger(port) || port <= 0) return null;
  activeControlPort = port;
  activeControlSerial = serial;
  return port;
}

function sendLineToSocket(port: number, command: string): Promise<CameraHardwareCaps> {
  return new Promise((resolve) => {
    let settled = false;
    let buffer = "";
    const finish = (resp: CameraHardwareCaps): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(resp);
    };

    const socket = createConnection({ host: "127.0.0.1", port }, () => {
      socket.write(`${command}\n`);
    });
    socket.setTimeout(2000);
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf-8");
      const nl = buffer.indexOf("\n");
      if (nl !== -1) {
        const line = buffer.slice(0, nl).trim();
        try {
          finish(JSON.parse(line) as CameraHardwareCaps);
        } catch {
          finish({ ok: false, error: "Invalid control response" });
        }
      }
    });
    socket.on("timeout", () => finish({ ok: false, error: "Control socket timed out" }));
    socket.on("error", (err) => finish({ ok: false, error: err.message }));
  });
}

const ALLOWED_CAMERA_COMMANDS = new Set([
  "CAPS",
  "AF_MODE",
  "FOCUS_LOCK",
  "FOCUS_TRIGGER",
  "FOCUS_DIST",
  "EV",
  "AE_LOCK",
  "AWB_LOCK",
  "HDR",
  "STAB",
  "TORCH",
  "ZOOM",
  "TAP_FOCUS",
  "METERING_RESET",
]);

export function isValidCameraControlCommand(cmd: string, arg?: string): boolean {
  if (!ALLOWED_CAMERA_COMMANDS.has(cmd)) return false;
  if (cmd === "CAPS" || cmd === "FOCUS_TRIGGER" || cmd === "METERING_RESET") return true;
  if (arg === undefined) return false;
  if (cmd === "TAP_FOCUS") {
    const parts = arg.trim().split(/\s+/);
    if (parts.length !== 2) return false;
    const x = Number(parts[0]);
    const y = Number(parts[1]);
    return Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x <= 1 && y >= 0 && y <= 1;
  }
  if (cmd === "AF_MODE") return ["continuous", "auto", "manual"].includes(arg);
  if (cmd === "FOCUS_LOCK" || cmd === "AE_LOCK" || cmd === "AWB_LOCK" || cmd === "HDR" || cmd === "STAB" || cmd === "TORCH") {
    return arg === "0" || arg === "1" || arg === "true" || arg === "false";
  }
  if (cmd === "EV") return /^-?\d{1,3}$/.test(arg);
  if (cmd === "FOCUS_DIST" || cmd === "ZOOM") {
    const n = Number(arg);
    return Number.isFinite(n) && n >= 0 && n <= 100;
  }
  return false;
}

export async function sendCameraControl(cmd: string, arg?: string): Promise<CameraHardwareCaps> {
  if (!isValidCameraControlCommand(cmd, arg)) {
    return { ok: false, error: "Invalid camera control command" };
  }
  const port = await ensureControlPort();
  if (!port) {
    return { ok: false, error: "Phone control channel unavailable (needs patched scrcpy-server)" };
  }
  const line = arg !== undefined && arg !== "" ? `${cmd} ${arg}` : cmd;
  let resp = await sendLineToSocket(port, line);
  if (!resp.ok && resp.error && /ECONNREFUSED|ECONNRESET|timed out/i.test(resp.error)) {
    clearControlForward();
    const retryPort = await ensureControlPort();
    if (retryPort) {
      resp = await sendLineToSocket(retryPort, line);
    }
  }
  return resp;
}

type StartStreamAttemptResult =
  | { success: true; pid: number }
  | { success: false; error: string; cameraInUse?: boolean; serial?: string };

interface ForceStopCameraAppsResult {
  stopped: string[];
  failed: string[];
}

async function forceStopActiveCameraAppsAsync(serial: string): Promise<ForceStopCameraAppsResult> {
  const adbPath = resolveExecutable("adb");
  const dumpsys = await new Promise<string>((resolve) => {
    execFile(
      adbPath,
      ["-s", serial, "shell", "dumpsys", "media.camera"],
      { timeout: 3000, encoding: "utf-8", windowsHide: true },
      (_err, stdout) => resolve(stdout ?? ""),
    );
  });
  const packages = parseActiveCameraPackages(dumpsys);
  const stopped: string[] = [];
  const failed: string[] = [];

  for (const pkg of packages) {
    const ok = await new Promise<boolean>((resolve) => {
      execFile(
        adbPath,
        ["-s", serial, "shell", "am", "force-stop", pkg],
        { timeout: 3000, encoding: "utf-8", windowsHide: true },
        (err, stdout, stderr) => {
          const out = `${stdout ?? ""}${stderr ?? ""}`.toLowerCase();
          resolve(!err && !out.includes("securityexception") && !out.includes("permission denial"));
        },
      );
    });
    if (ok) {
      stopped.push(pkg);
    } else {
      failed.push(pkg);
    }
  }
  return { stopped, failed };
}

async function startStreamOnce(options: StartStreamOptions, keepFxOnFailure: boolean = false): Promise<StartStreamAttemptResult> {
  if (stopRequested) return { success: false, error: "Stream stopped" };
  if (isRunning()) return { success: false, error: "A stream is already running" };

  const validation = buildScrcpyCommand(options);
  if (!validation.success) return validation;

  const scrcpy = checkDependency("scrcpy");
  if (!scrcpy.available) {
    return { success: false, error: `scrcpy was not found. Expected: ${scrcpy.executable}` };
  }

  const adb = checkDependency("adb");
  if (!adb.available) {
    return { success: false, error: `ADB was not found. Expected: ${adb.executable}` };
  }

  const devices = getDevices();
  const selectedDevice = options.serial
    ? devices.find((device) => device.serial === options.serial)
    : devices.find((device) => device.state === "device");
  if (!selectedDevice) return { success: false, error: "No authorized Android device found" };
  if (selectedDevice.state !== "device") {
    return { success: false, error: `Android device is ${selectedDevice.state}. Approve the USB debugging prompt on the phone.` };
  }

  const rawDevice = process.platform === "linux" ? findRawV4l2LoopbackDevice() : null;
  const outDevice = findV4l2LoopbackDevice();
  const useFx = Boolean(
    rawDevice &&
    resolveFxBinary() &&
    (await ensureFxProcess(rawDevice, outDevice, options.resolution, options)),
  );

  const command = useFx && rawDevice
    ? buildScrcpyCommand({ ...options, zoom: "1x", mirror: "off", rotation: "0" }, process.platform, rawDevice)
    : validation;
  if (!command.success) {
    if (useFx && !keepFxOnFailure) stopFxProcess();
    return command;
  }

  const paths = getStatePaths();
  mkdirSync(paths.directory, { recursive: true });
  const logDescriptor = openSync(paths.log, "w");
  let child: ChildProcess;

  const spawnEnv = getScrcpySpawnEnv();
  const useStdbuf = process.platform === "linux" && existsSync("/usr/bin/stdbuf");
  const spawnCmd = useStdbuf ? "/usr/bin/stdbuf" : scrcpy.executable;
  const spawnArgs = useStdbuf ? ["-oL", "-eL", scrcpy.executable, ...command.args] : command.args;

  try {
    child = spawn(spawnCmd, spawnArgs, {
      detached: true,
      stdio: ["ignore", logDescriptor, logDescriptor],
      windowsHide: false,
      env: spawnEnv,
    });
  } catch (error) {
    closeSync(logDescriptor);
    if (useFx && !keepFxOnFailure) stopFxProcess();
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
  closeSync(logDescriptor);

  if (!child.pid) {
    child.kill("SIGTERM");
    if (useFx && !keepFxOnFailure) stopFxProcess();
    return { success: false, error: "scrcpy started without a process ID" };
  }

  activeProcess = child;
  child.unref();
  const pid = child.pid;
  child.once("exit", () => {
    if (activeProcess === child) activeProcess = null;
    clearProcessState(pid);
  });

  const startupError = await waitForStartup(child, paths.log, 5000);
  if (startupError) {
    const log = existsSync(paths.log) ? readFileSync(paths.log, "utf-8") : "";
    if (activeProcess === child) activeProcess = null;
    if (child.exitCode === null && !child.killed) child.kill("SIGTERM");
    if (useFx && !keepFxOnFailure) stopFxProcess();
    return {
      success: false,
      error: describeStartupFailure(log, startupError),
      cameraInUse: isCameraInUseError(log),
      serial: selectedDevice.serial,
    };
  }
  if (activeProcess !== child || child.exitCode !== null || child.killed) {
    if (useFx && !keepFxOnFailure) stopFxProcess();
    return { success: false, error: "scrcpy stopped before startup completed" };
  }
  if (useFx) {
    signalFxResumeInput();
  }

  try {
    activeControlSerial = selectedDevice.serial;
    writeFileSync(paths.pid, String(child.pid));
    writeFileSync(paths.config, [
      `res=${options.resolution}`,
      `fps=${options.fps}`,
      `camera_id=${options.cameraId}`,
      `serial=${selectedDevice.serial}`,
      `device=${useFx ? outDevice : command.outputDevice}`,
      `output=${command.output}`,
      `rotation=${options.rotation ?? "0"}`,
      `quality=${options.quality ?? "high"}`,
      `mirror=${options.mirror ?? "off"}`,
      `zoom=${options.zoom ?? "1x"}`,
      `pan_x=${(options.panX ?? 0).toFixed(3)}`,
      `pan_y=${(options.panY ?? 0).toFixed(3)}`,
      `brightness=${(options.brightness ?? 0).toFixed(1)}`,
      `contrast=${(options.contrast ?? 1).toFixed(2)}`,
      `saturation=${(options.saturation ?? 1).toFixed(2)}`,
      `tone_boost=${(options.toneBoost ?? 0).toFixed(2)}`,
      `temperature=${(options.temperature ?? 0).toFixed(1)}`,
      `tint=${(options.tint ?? 0).toFixed(1)}`,
      `gamma=${(options.gamma ?? 1).toFixed(2)}`,
      `sharpness=${(options.sharpness ?? 0).toFixed(2)}`,
      `lut=${options.lut ?? "none"}`,
      `lut_strength=${(options.lutStrength ?? 1).toFixed(2)}`,
      `privacy=${options.privacy ? "1" : "0"}`,
      `bokeh=${(options.bokeh ?? 0).toFixed(2)}`,
      `spotlight=${(options.spotlight ?? 0).toFixed(2)}`,
      `face_x=${(options.faceX ?? 0).toFixed(3)}`,
      `face_y=${(options.faceY ?? 0).toFixed(3)}`,
      `overlay_mode=${options.overlayMode ?? "none"}`,
      `overlay_text=${sanitizeOverlayText(options.overlayText)}`,
      `aspect_ratio=${options.aspectRatio ?? "16:9"}`,
      `fx=${useFx ? "1" : "0"}`,
      "",
    ].join("\n"));

    if (options.stayAwake || options.turnScreenOff) {
      void applyDevicePowerMode(selectedDevice.serial, {
        stayAwake: options.stayAwake,
        turnScreenOff: options.turnScreenOff,
      });
    }

    return { success: true, pid };
  } catch (error) {
    child.kill("SIGTERM");
    activeProcess = null;
    clearProcessState(pid);
    if (useFx && !keepFxOnFailure) stopFxProcess();
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function isUhdResolution(resolution: string): boolean {
  const match = resolution.match(/^(\d+)x(\d+)$/);
  if (!match) return false;
  return Number(match[1]) * Number(match[2]) > 2560 * 1440;
}

function isEncoderFailureError(error?: string): boolean {
  if (!error) return false;
  const lower = error.toLowerCase();
  return (
    lower.includes("video encoder") ||
    lower.includes("capture/encoding error") ||
    lower.includes("illegalstateexception") ||
    lower.includes("camera capture failed")
  );
}

async function startStreamWithAutoClose(options: StartStreamOptions, keepFxOnFailure: boolean = false): Promise<StartStreamResult> {
  const first = await startStreamOnce(options, keepFxOnFailure);
  if (first.success) return { success: true, pid: first.pid };

  if (!first.cameraInUse && !stopRequested && (options.videoCodec ?? "h264") === "h264" && isUhdResolution(options.resolution) && isEncoderFailureError(first.error)) {
    const hevcRetry = await startStreamOnce({ ...options, videoCodec: "h265" }, keepFxOnFailure);
    if (hevcRetry.success) return { success: true, pid: hevcRetry.pid };
    return { success: false, error: first.error || hevcRetry.error };
  }

  if (first.cameraInUse && first.serial && !stopRequested) {
    const { stopped, failed } = await forceStopActiveCameraAppsAsync(first.serial);
    if (stopRequested) return { success: false, error: "Stream stopped" };
    if (stopped.length > 0) {
      await new Promise((resolve) => setTimeout(resolve, 450));
      if (stopRequested) return { success: false, error: "Stream stopped" };
      const retry = await startStreamOnce(options, keepFxOnFailure);
      if (retry.success) return { success: true, pid: retry.pid };
      if (retry.cameraInUse) {
        return {
          success: false,
          error: `Closed ${stopped.join(", ")}, but the phone camera is still busy. Exit any active camera/video-call screen on your phone or switch to another lens, then try again.`,
        };
      }
      return { success: false, error: retry.error };
    }
    if (failed.length > 0) {
      return {
        success: false,
        error: `Camera is in use by ${failed.join(", ")}, and Android blocked auto-closing it. Close the app manually on your phone (or enable 'USB debugging (Security settings)' in Developer options) and try again.`,
      };
    }
    return {
      success: false,
      error: "The selected phone camera is busy in another app (could not identify which app). Close any camera or video-call app on your phone, or switch to another lens and try again.",
    };
  }

  return { success: false, error: first.error };
}

let activeStayAwakeSerial: string | null = null;

function runAdbShellAsync(serial: string, args: string[], timeoutMs = 2500): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      resolveExecutable("adb"),
      ["-s", serial, "shell", ...args],
      { timeout: timeoutMs, encoding: "utf-8", windowsHide: true },
      (_err, stdout) => resolve(stdout ?? ""),
    );
  });
}

export async function applyDevicePowerMode(
  serial: string,
  opts: { stayAwake?: boolean; turnScreenOff?: boolean },
): Promise<void> {
  if (!serial) return;
  if (opts.stayAwake) {
    activeStayAwakeSerial = serial;
    await runAdbShellAsync(serial, ["svc", "power", "stayon", "true"]);
  } else if (activeStayAwakeSerial === serial) {
    activeStayAwakeSerial = null;
    await runAdbShellAsync(serial, ["svc", "power", "stayon", "false"]);
  }

  if (opts.turnScreenOff) {
    const powerDump = await runAdbShellAsync(serial, ["dumpsys", "power"]);
    const isAwake = /mWakefulness=Awake/i.test(powerDump) || /Display Power:\s*state=ON/i.test(powerDump);
    if (isAwake || !powerDump) {
      await runAdbShellAsync(serial, ["input", "keyevent", "223"]);
    }
  }
}

export function restoreDevicePowerMode(): void {
  if (!activeStayAwakeSerial) return;
  const serial = activeStayAwakeSerial;
  activeStayAwakeSerial = null;
  try {
    execFile(
      resolveExecutable("adb"),
      ["-s", serial, "shell", "svc", "power", "stayon", "false"],
      { timeout: 2000, windowsHide: true },
      () => {},
    );
  } catch {
    // Ignore cleanup errors.
  }
}

export async function setLivePowerMode(opts: { stayAwake?: boolean; turnScreenOff?: boolean }): Promise<boolean> {
  const serial = getCurrentConfig().serial || activeControlSerial;
  if (!serial || !isRunning()) return false;
  await applyDevicePowerMode(serial, opts);
  return true;
}

export async function startStream(options: StartStreamOptions): Promise<StartStreamResult> {
  if (streamStarting) return { success: false, error: "A stream is already starting" };
  streamStarting = true;
  stopRequested = false;
  try {
    return await startStreamWithAutoClose(options);
  } finally {
    streamStarting = false;
  }
}

function stopScrcpyOnly(): boolean {
  clearControlForward();
  const pid = isRunning();
  if (!pid) return false;

  try {
    if (activeProcess?.pid === pid) {
      activeProcess.kill("SIGTERM");
      activeProcess = null;
    } else if (process.platform === "win32") {
      process.kill(pid, "SIGTERM");
    } else {
      try {
        process.kill(-pid, "SIGTERM");
      } catch {
        process.kill(pid, "SIGTERM");
      }
    }
  } catch {
    clearProcessState(pid);
    return false;
  }

  clearProcessState(pid);
  return true;
}

export function stopStream(): boolean {
  stopRequested = true;
  const stopped = stopScrcpyOnly();
  stopFxProcess();
  restoreDevicePowerMode();
  return stopped;
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForPidExit(pid: number, timeoutMs: number = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  try {
    if (process.platform === "win32") {
      process.kill(pid, "SIGKILL");
    } else {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        process.kill(pid, "SIGKILL");
      }
    }
  } catch {
    // Process may have exited right before SIGKILL.
  }

  const killDeadline = Date.now() + 1000;
  while (Date.now() < killDeadline && isProcessAlive(pid)) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  await new Promise((resolve) => setTimeout(resolve, 250));
}

/** Stops any active stream and waits until the scrcpy process has exited. */
export async function stopStreamAsync(keepFx: boolean = false): Promise<boolean> {
  const pid = isRunning();
  if (!pid) {
    if (!keepFx) stopFxProcess();
    return false;
  }
  const stopped = stopScrcpyOnly();
  if (keepFx) {
    signalFxReleaseInput();
  } else {
    stopFxProcess();
    restoreDevicePowerMode();
  }
  await waitForPidExit(pid);
  return stopped;
}

export interface KeepFxRestartCheck {
  platform: NodeJS.Platform;
  hasFxProcess: boolean;
  hasRawDevice: boolean;
  hasFxBinary: boolean;
  currentResolution?: string;
  nextResolution: string;
  hasConsumers: boolean;
}

/**
 * Keeps the camio-fx output pipeline alive across restarts when consumers are
 * reading the virtual camera or when stepping resolution down, so apps like Meet
 * never lose the V4L2 stream and camio-fx scales the new input to match.
 */
export function shouldKeepFxOnRestart(check: KeepFxRestartCheck): boolean {
  if (check.platform !== "linux" || !check.hasFxProcess || !check.hasRawDevice || !check.hasFxBinary) {
    return false;
  }
  if (check.currentResolution === check.nextResolution || check.hasConsumers) {
    return true;
  }
  const curPx = resolutionPixels(check.currentResolution ?? "");
  const nextPx = resolutionPixels(check.nextResolution);
  return curPx > 0 && nextPx > 0 && nextPx <= curPx;
}

/** Atomically restarts the active camera stream with new options. */
export async function restartStream(options: StartStreamOptions): Promise<StartStreamResult> {
  if (streamStarting) return { success: false, error: "A stream is already starting" };
  const validation = buildScrcpyCommand(options);
  if (!validation.success) return validation;

  streamStarting = true;
  stopRequested = false;
  try {
    const currentConfig = getCurrentConfig();
    const outDevice = currentConfig.device || findV4l2LoopbackDevice();
    const keepFx = shouldKeepFxOnRestart({
      platform: process.platform,
      hasFxProcess: Boolean(readStoredFxPid()),
      hasRawDevice: Boolean(findRawV4l2LoopbackDevice()),
      hasFxBinary: Boolean(resolveFxBinary()),
      currentResolution: currentConfig.res,
      nextResolution: options.resolution,
      hasConsumers: getVirtualCameraConsumers(outDevice, true).length > 0,
    });
    await stopStreamAsync(keepFx);
    const result = await startStreamWithAutoClose(options, keepFx);
    if (!result.success && keepFx) {
      stopFxProcess();
    }
    return result;
  } finally {
    streamStarting = false;
  }
}

let lastConsumerCheckMs = 0;
let cachedConsumers: string[] = [];

/** Returns unique external process names currently reading the virtual camera device on Linux. */
export function getVirtualCameraConsumers(devicePath?: string, forceRefresh: boolean = false): string[] {
  if (process.platform !== "linux" || !devicePath || !devicePath.startsWith("/dev/video")) {
    return [];
  }
  const now = Date.now();
  if (!forceRefresh && now - lastConsumerCheckMs < 2500) {
    return cachedConsumers;
  }
  lastConsumerCheckMs = now;
  const consumers = new Set<string>();
  const ignored = new Set(["camio-fx", "scrcpy", "electron", "node"]);
  try {
    const pids = readdirSync("/proc");
    for (const pid of pids) {
      if (!/^\d+$/.test(pid)) continue;
      let fds: string[];
      try {
        fds = readdirSync(`/proc/${pid}/fd`);
      } catch {
        continue;
      }
      let matched = false;
      for (const fd of fds) {
        try {
          const target = readlinkSync(`/proc/${pid}/fd/${fd}`);
          if (target === devicePath) {
            matched = true;
            break;
          }
        } catch {
          // Ignore unreadable fd
        }
      }
      if (!matched) continue;
      try {
        const comm = readFileSync(`/proc/${pid}/comm`, "utf-8").trim();
        if (comm && !ignored.has(comm.toLowerCase())) {
          consumers.add(comm);
        }
      } catch {
        // Ignore unreadable comm
      }
    }
  } catch {
    // Ignore /proc errors
  }
  cachedConsumers = Array.from(consumers);
  return cachedConsumers;
}
