import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createConnection } from "node:net";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";

export const PREFERRED_RESOLUTIONS = ["1920x1080", "1280x720", "1920x1440", "2560x1440", "3840x2160"];
export const WINDOWS_CAPTURE_TITLE = "PopDroidCam Camera";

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

export type VideoQuality = "low" | "medium" | "high" | "ultra";
export const VIDEO_QUALITY_OPTIONS: VideoQuality[] = ["low", "medium", "high", "ultra"];
export const VIDEO_QUALITY_BITRATES: Record<VideoQuality, string> = {
  low: "4M",
  medium: "8M",
  high: "16M",
  ultra: "32M",
};

export interface Device {
  serial: string;
  state: string;
  type: "WiFi" | "USB";
  model?: string;
  battery?: number;
  charging?: boolean;
}

export interface Camera {
  facing: string;
  fps: string[];
  resolutions: string[];
}

export interface Config {
  [key: string]: string;
}

export interface StatePaths {
  directory: string;
  pid: string;
  config: string;
  log: string;
}

export interface DependencyStatus {
  available: boolean;
  executable: string;
}

export interface RuntimeInfo {
  platform: NodeJS.Platform;
  output: "obs" | "v4l2";
  captureTitle?: string;
  obsInstalled?: boolean;
  stateDirectory: string;
  dependencies: {
    adb: DependencyStatus;
    scrcpy: DependencyStatus;
  };
}

export interface StartStreamOptions {
  cameraId: string;
  resolution: string;
  fps: string;
  serial?: string;
  rotation?: Rotation;
  quality?: VideoQuality;
  mirror?: Mirror;
  zoom?: string;
  brightness?: number;
  contrast?: number;
  saturation?: number;
  toneBoost?: number;
}

export interface LiveEffectsOptions {
  rotation?: Rotation;
  mirror?: Mirror;
  zoom?: string;
  brightness?: number;
  contrast?: number;
  saturation?: number;
  toneBoost?: number;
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

export function getStatePaths(
  platform: NodeJS.Platform = process.platform,
  environment: Environment = process.env,
  home: string = homedir(),
): StatePaths {
  const paths = platform === "win32" ? win32 : posix;
  const localAppData = environment.LOCALAPPDATA?.trim();
  const directory = platform === "win32"
    ? paths.join(localAppData || paths.join(home, "AppData", "Local"), "PopDroidCam")
    : paths.join(home, ".local", "state", "popdroidcam");

  return {
    directory,
    pid: paths.join(directory, "pid"),
    config: paths.join(directory, "config"),
    log: paths.join(directory, "scrcpy.log"),
  };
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
  const configuredDirectory = environment.POPDROIDCAM_BIN_DIR?.trim();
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
  if ("serial" in value && value.serial !== undefined && typeof value.serial !== "string") return false;
  if ("rotation" in value && value.rotation !== undefined && (typeof value.rotation !== "string" || !rotations.has(value.rotation))) return false;
  if ("quality" in value && value.quality !== undefined && (typeof value.quality !== "string" || !qualities.has(value.quality))) return false;
  if ("mirror" in value && value.mirror !== undefined && (typeof value.mirror !== "string" || !mirrors.has(value.mirror))) return false;
  if ("zoom" in value && value.zoom !== undefined && (typeof value.zoom !== "string" || parseZoomFactor(value.zoom) === null)) return false;
  if ("brightness" in value && value.brightness !== undefined && !isFiniteInRange(value.brightness, -80, 80)) return false;
  if ("contrast" in value && value.contrast !== undefined && !isFiniteInRange(value.contrast, 0.5, 2.0)) return false;
  if ("saturation" in value && value.saturation !== undefined && !isFiniteInRange(value.saturation, 0.0, 2.0)) return false;
  if ("toneBoost" in value && value.toneBoost !== undefined && !isFiniteInRange(value.toneBoost, 0.0, 1.0)) return false;
  return true;
}

export function isLiveEffectsOptions(value: unknown): value is LiveEffectsOptions {
  if (typeof value !== "object" || value === null) return false;
  if ("rotation" in value && value.rotation !== undefined && (typeof value.rotation !== "string" || !rotations.has(value.rotation))) return false;
  if ("mirror" in value && value.mirror !== undefined && (typeof value.mirror !== "string" || !mirrors.has(value.mirror))) return false;
  if ("zoom" in value && value.zoom !== undefined && (typeof value.zoom !== "string" || parseZoomFactor(value.zoom) === null)) return false;
  if ("brightness" in value && value.brightness !== undefined && !isFiniteInRange(value.brightness, -80, 80)) return false;
  if ("contrast" in value && value.contrast !== undefined && !isFiniteInRange(value.contrast, 0.5, 2.0)) return false;
  if ("saturation" in value && value.saturation !== undefined && !isFiniteInRange(value.saturation, 0.0, 2.0)) return false;
  if ("toneBoost" in value && value.toneBoost !== undefined && !isFiniteInRange(value.toneBoost, 0.0, 1.0)) return false;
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

export function findV4l2LoopbackDevice(): string {
  try {
    const devices = listVirtualVideoDevices();
    const primary = devices.find(({ name }) => name === "PopDroidCam")
      ?? devices.find(({ name }) => (name.includes("PopDroidCam") && !name.includes("Raw")) || name.includes("Android") || name.includes("v4l2loopback"));
    if (primary) return `/dev/${primary.entry}`;
  } catch {
    return "/dev/video6";
  }
  return "/dev/video6";
}

export function findRawV4l2LoopbackDevice(): string | null {
  try {
    const raw = listVirtualVideoDevices().find(({ name }) => name === "PopDroidCam-Raw");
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
    return null;
  }

  if (!isScrcpyCommandLine(readProcessCommandLine(pid))) {
    removeFile(paths.pid);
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
    captureTitle: windows ? WINDOWS_CAPTURE_TITLE : undefined,
    obsInstalled: windows ? isObsInstalled() : undefined,
    stateDirectory: getStatePaths().directory,
    dependencies: {
      adb: checkDependency("adb"),
      scrcpy: checkDependency("scrcpy"),
    },
  };
}

export function getBatteryInfo(serial?: string): { level: number; charging: boolean } | null {
  try {
    const args = serial ? ["-s", serial, "shell", "dumpsys", "battery"] : ["shell", "dumpsys", "battery"];
    const result = spawnSync(resolveExecutable("adb"), args, { timeout: 3000, encoding: "utf-8", windowsHide: true });
    if (result.status !== 0) return null;

    const levelMatch = result.stdout.match(/level:\s*(\d+)/);
    const statusMatch = result.stdout.match(/status:\s*(\d+)/);
    if (!levelMatch) return null;

    return {
      level: Number.parseInt(levelMatch[1], 10),
      charging: statusMatch ? Number.parseInt(statusMatch[1], 10) === 2 : false,
    };
  } catch {
    return null;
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

    return parseAdbDevices(result.stdout).map((device) => {
      const batteryInfo = device.state === "device" ? getBatteryInfo(device.serial) : null;
      return {
        ...device,
        battery: batteryInfo?.level,
        charging: batteryInfo?.charging,
      };
    });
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
      const state = parts[1];
      if (!serial || !state) continue;

      const modelMatch = line.match(/model:(\S+)/);
      const model = modelMatch ? modelMatch[1].replace(/_/g, " ") : undefined;
      devices.push({
        serial,
        state,
        type: serial.includes(":") ? "WiFi" : "USB",
        model,
      });
  }
  return devices;
}

export function getCameraSizes(serial?: string): Record<string, Camera> {
  try {
    const args = ["--video-source=camera", "--list-camera-sizes"];
    if (serial) args.push(`--serial=${serial}`);

    const result = spawnSync(resolveExecutable("scrcpy"), args, { timeout: 15000, encoding: "utf-8", windowsHide: true });
    return parseCameraSizes(result.stdout + result.stderr);
  } catch {
    return {};
  }
}

export function parseCameraSizes(output: string): Record<string, Camera> {
  const cameras: Record<string, Camera> = {};
  let currentId: string | null = null;

  for (const line of output.split(/\r?\n/)) {
    const headerMatch = line.match(/--camera-id=(\d+)\s+\((\w+),\s*\d+x\d+,\s*fps=[{\[]([^}\]]+)[}\]]/);
    if (headerMatch) {
      currentId = headerMatch[1];
      cameras[currentId] = {
        facing: headerMatch[2],
        fps: headerMatch[3].split(",").map((fps) => fps.trim()),
        resolutions: [],
      };
      continue;
    }

    if (!currentId) continue;
    const resolutionMatch = line.match(/^\s+-\s*(\d+x\d+)/);
    if (resolutionMatch) cameras[currentId].resolutions.push(resolutionMatch[1]);
  }
  return cameras;
}

export function adbConnect(ip: string, port: string): boolean {
  if (!ip.trim() || !/^\d{1,5}$/.test(port)) return false;
  try {
    const result = spawnSync(resolveExecutable("adb"), ["connect", `${ip}:${port}`], {
      timeout: 10000,
      encoding: "utf-8",
      windowsHide: true,
    });
    return `${result.stdout}${result.stderr}`.toLowerCase().includes("connected");
  } catch {
    return false;
  }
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

export interface WirelessAdbEndpoint {
  ip: string;
  port: string;
}

/** Parses `avahi-browse -trp _adb-tls-connect._tcp` output for resolved IPv4 endpoints. */
export function parseMdnsAdbConnectServices(output: string): WirelessAdbEndpoint[] {
  const seen = new Set<string>();
  const endpoints: WirelessAdbEndpoint[] = [];
  for (const line of output.split(/\r?\n/)) {
    if (!line.startsWith("=;")) continue;
    const parts = line.split(";");
    const protocol = parts[2]?.trim();
    const ip = parts[7]?.trim();
    const port = parts[8]?.trim();
    if (protocol !== "IPv4" || !ip || !port || !/^\d{1,5}$/.test(port)) continue;
    const key = `${ip}:${port}`;
    if (seen.has(key)) continue;
    seen.add(key);
    endpoints.push({ ip, port });
  }
  return endpoints;
}

/** Discovers paired wireless ADB devices via mDNS and connects if none are currently attached. */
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
      timeout: 3500,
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
  if (!/^\d+(\.\d+)?$/.test(options.fps) || Number(options.fps) <= 0) {
    return { success: false, error: "Invalid frame rate" };
  }

  const quality = options.quality ?? "high";
  const args = [
    "--video-source=camera",
    `--camera-id=${options.cameraId}`,
    `--camera-size=${options.resolution}`,
    `--camera-fps=${options.fps}`,
    `--video-bit-rate=${VIDEO_QUALITY_BITRATES[quality]}`,
    "--video-codec=h264",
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
        if (isStartupReadyLog(readFileSync(logPath, "utf-8"), process.platform)) finish(null);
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

export function describeStartupFailure(log: string, fallback: string): string {
  const normalized = log.toLowerCase();
  if (normalized.includes("unauthorized")) {
    return "Android device is unauthorized. Approve the USB debugging prompt on the phone.";
  }
  if (normalized.includes("camera") && (normalized.includes("in use") || normalized.includes("busy"))) {
    return "The selected phone camera is already in use by another app.";
  }
  if (normalized.includes("camera") && (normalized.includes("not found") || normalized.includes("invalid camera"))) {
    return "The selected phone camera is unavailable. Detect cameras again.";
  }
  if (normalized.includes("encoder") && (normalized.includes("failed") || normalized.includes("error"))) {
    return "The phone could not start its video encoder. Try 1280x720 at 30 fps.";
  }
  const detail = log.split(/\r?\n/).reverse().find((line) => /error|failed|fatal|permission denied/i.test(line));
  if (detail) return `${fallback}: ${detail.trim().slice(0, 300)}`;
  return fallback;
}

let activeFxProcess: ChildProcess | null = null;
let activeFxResolution: string | null = null;

function getFxPaths() {
  const paths = getStatePaths();
  return {
    binary: join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "popdroidcam-fx"),
    devBinary: join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "popdroidcam-fx"),
    pid: join(paths.directory, "fx.pid"),
    config: join(paths.directory, "fx.conf"),
    log: join(paths.directory, "fx.log"),
  };
}

function resolveFxBinary(): string | null {
  if (process.platform !== "linux") return null;
  const fx = getFxPaths();
  if (existsSync(fx.binary)) return fx.binary;
  if (existsSync(fx.devBinary)) return fx.devBinary;
  const cwdBin = join(process.cwd(), "bin", "popdroidcam-fx");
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

function writeFxConfig(effects: LiveEffectsOptions): void {
  const paths = getStatePaths();
  const fx = getFxPaths();
  mkdirSync(paths.directory, { recursive: true });
  const current = getCurrentConfig();
  const zoomRaw = effects.zoom ?? current.zoom ?? "1x";
  const factor = parseZoomFactor(zoomRaw) ?? 1;
  const mirror = effects.mirror ?? (current.mirror === "on" ? "on" : "off");
  const rotation = effects.rotation ?? (rotations.has(current.rotation ?? "") ? (current.rotation as Rotation) : "0");
  const brightness = effects.brightness ?? (Number.parseFloat(current.brightness ?? "0") || 0);
  const contrast = effects.contrast ?? (Number.parseFloat(current.contrast ?? "1") || 1);
  const saturation = effects.saturation ?? (Number.parseFloat(current.saturation ?? "1") || 1);
  const toneBoost = effects.toneBoost ?? (Number.parseFloat(current.tone_boost ?? "0") || 0);

  writeFileSync(fx.config, [
    `zoom=${factor.toFixed(2)}`,
    `mirror=${mirror === "on" ? "1" : "0"}`,
    `rotation=${rotation}`,
    `brightness=${brightness.toFixed(1)}`,
    `contrast=${contrast.toFixed(2)}`,
    `saturation=${saturation.toFixed(2)}`,
    `tone_boost=${toneBoost.toFixed(2)}`,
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

export function stopFxProcess(): void {
  const fx = getFxPaths();
  const pid = readStoredFxPid();
  activeFxProcess = null;
  activeFxResolution = null;
  removeFile(fx.pid);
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
  writeFxConfig(options);

  const existingPid = readStoredFxPid();
  if (existingPid && activeFxResolution === resolution) {
    signalFxReleaseInput();
    return true;
  }

  if (existingPid) {
    stopFxProcess();
    await waitForPidExit(existingPid, 1500);
  }

  const [widthText, heightText] = resolution.split("x");
  const logFd = openSync(fx.log, "w");
  let child: ChildProcess;
  try {
    child = spawn(bin, [rawDevice, outDevice, widthText, heightText, fx.config], {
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
  activeFxResolution = resolution;
  child.unref();
  writeFileSync(fx.pid, String(child.pid));
  child.once("exit", () => {
    if (activeFxProcess === child) {
      activeFxProcess = null;
      activeFxResolution = null;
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
  const nextZoom = effects.zoom ?? current.zoom ?? "1x";
  const nextMirror = effects.mirror ?? (current.mirror === "on" ? "on" : "off");
  const nextRotation = effects.rotation ?? (rotations.has(current.rotation ?? "") ? (current.rotation as Rotation) : "0");
  const nextBrightness = effects.brightness ?? (Number.parseFloat(current.brightness ?? "0") || 0);
  const nextContrast = effects.contrast ?? (Number.parseFloat(current.contrast ?? "1") || 1);
  const nextSaturation = effects.saturation ?? (Number.parseFloat(current.saturation ?? "1") || 1);
  const nextToneBoost = effects.toneBoost ?? (Number.parseFloat(current.tone_boost ?? "0") || 0);

  writeFxConfig({
    zoom: nextZoom,
    mirror: nextMirror,
    rotation: nextRotation,
    brightness: nextBrightness,
    contrast: nextContrast,
    saturation: nextSaturation,
    toneBoost: nextToneBoost,
  });

  if (existsSync(paths.config)) {
    const updated = {
      ...current,
      zoom: nextZoom,
      mirror: nextMirror,
      rotation: nextRotation,
      brightness: nextBrightness.toFixed(1),
      contrast: nextContrast.toFixed(2),
      saturation: nextSaturation.toFixed(2),
      tone_boost: nextToneBoost.toFixed(2),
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
  const match = logText.match(/PopDroidCam control socket:\s*([A-Za-z0-9_.-]+)/);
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
]);

export function isValidCameraControlCommand(cmd: string, arg?: string): boolean {
  if (!ALLOWED_CAMERA_COMMANDS.has(cmd)) return false;
  if (cmd === "CAPS" || cmd === "FOCUS_TRIGGER") return true;
  if (arg === undefined) return false;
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

async function startStreamOnce(options: StartStreamOptions, keepFxOnFailure: boolean = false): Promise<StartStreamResult> {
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

  const customServer = resolveCustomScrcpyServer();
  const spawnEnv = customServer ? { ...process.env, SCRCPY_SERVER_PATH: customServer } : process.env;

  try {
    child = spawn(scrcpy.executable, command.args, {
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
    return { success: false, error: describeStartupFailure(log, startupError) };
  }
  if (activeProcess !== child || child.exitCode !== null || child.killed) {
    if (useFx && !keepFxOnFailure) stopFxProcess();
    return { success: false, error: "scrcpy stopped before startup completed" };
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
      `brightness=${(options.brightness ?? 0).toFixed(1)}`,
      `contrast=${(options.contrast ?? 1).toFixed(2)}`,
      `saturation=${(options.saturation ?? 1).toFixed(2)}`,
      `tone_boost=${(options.toneBoost ?? 0).toFixed(2)}`,
      `fx=${useFx ? "1" : "0"}`,
      "",
    ].join("\n"));

    return { success: true, pid };
  } catch (error) {
    child.kill("SIGTERM");
    activeProcess = null;
    clearProcessState(pid);
    if (useFx && !keepFxOnFailure) stopFxProcess();
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function startStream(options: StartStreamOptions): Promise<StartStreamResult> {
  if (streamStarting) return { success: false, error: "A stream is already starting" };
  streamStarting = true;
  try {
    return await startStreamOnce(options);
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
  const stopped = stopScrcpyOnly();
  stopFxProcess();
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
  }
  await waitForPidExit(pid);
  return stopped;
}

/** Atomically restarts the active camera stream with new options. */
export async function restartStream(options: StartStreamOptions): Promise<StartStreamResult> {
  if (streamStarting) return { success: false, error: "A stream is already starting" };
  const validation = buildScrcpyCommand(options);
  if (!validation.success) return validation;

  streamStarting = true;
  try {
    const keepFx = Boolean(
      process.platform === "linux" &&
      activeFxResolution === options.resolution &&
      findRawV4l2LoopbackDevice() &&
      resolveFxBinary(),
    );
    await stopStreamAsync(keepFx);
    return await startStreamOnce(options, keepFx);
  } finally {
    streamStarting = false;
  }
}
