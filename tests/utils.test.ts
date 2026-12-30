import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  WINDOWS_CAPTURE_TITLE,
  adbConnectDetailed,
  buildScrcpyCommand,
  cancelQrPairing,
  classifyThermalLevel,
  clearLastConnection,
  createThermalGuardState,
  describeStartupFailure,
  evaluateThermalGuard,
  generateQrPairingCredentials,
  getLastConnection,
  getQrPairingStatus,
  getStatePaths,
  isCameraInUseError,
  isLiveEffectsOptions,
  isStartStreamOptions,
  isValidCameraControlCommand,
  isScrcpyCommandLine,
  isStartupReadyLog,
  measureWirelessLatency,
  parseAdbDevices,
  parseBatteryDump,
  parseThermalServiceDump,
  parseWirelessEndpoint,
  parseAdbMdnsServicesOutput,
  parseActiveCameraPackages,
  parseCameraSizes,
  parseMdnsAdbConnectServices,
  parseMdnsAdbPairingServices,
  parseMdnsPairingPacket,
  parseMdnsServicePacketDetails,
  parseTrackDevicesFrames,
  parseZoomFactor,
  resolveExecutable,
  restartStream,
  saveLastConnection,
  shouldAcceptStartupTimeout,
  shouldKeepFxOnRestart,
  startQrPairing,
  stopStreamAsync,
} from "../src/utils.ts";

test("uses LocalAppData for Windows state", () => {
  const paths = getStatePaths("win32", { LOCALAPPDATA: "C:\\Users\\test\\AppData\\Local" }, "C:\\Users\\test");
  assert.equal(paths.directory, "C:\\Users\\test\\AppData\\Local\\Camio");
  assert.equal(paths.log, "C:\\Users\\test\\AppData\\Local\\Camio\\scrcpy.log");
});

test("preserves Linux state location", () => {
  const paths = getStatePaths("linux", {}, "/home/test");
  assert.equal(paths.directory, "/home/test/.local/state/camio");
});

test("prefers configured and packaged executables", () => {
  assert.equal(
    resolveExecutable("adb", "win32", { CAMIO_BIN_DIR: "C:\\tools" }, "C:\\app\\Camio.exe", () => false),
    "C:\\tools\\adb.exe",
  );
  assert.equal(
    resolveExecutable("scrcpy", "win32", {}, "C:\\app\\Camio.exe", () => true),
    "C:\\app\\resources\\bin\\scrcpy.exe",
  );
  assert.equal(resolveExecutable("scrcpy", "linux", {}, "/usr/bin/node", () => false), "scrcpy");
});

test("parses USB, Wi-Fi, and unauthorized ADB devices", () => {
  const devices = parseAdbDevices([
    "List of devices attached",
    "abc123 device product:test model:OnePlus_7T transport_id:1",
    "192.168.1.8:37123 device product:test model:Vivo_T4x transport_id:2",
    "adb-123456-xyz._adb-tls-connect._tcp device product:test model:Pixel_8 transport_id:3",
    "blocked unauthorized usb:1-1 transport_id:4",
    "",
  ].join("\r\n"));

  assert.deepEqual(devices, [
    { serial: "abc123", state: "device", type: "USB", model: "OnePlus 7T" },
    { serial: "192.168.1.8:37123", state: "device", type: "WiFi", model: "Vivo T4x" },
    { serial: "adb-123456-xyz._adb-tls-connect._tcp", state: "device", type: "WiFi", model: "Pixel 8" },
    { serial: "blocked", state: "unauthorized", type: "USB", model: undefined },
  ]);
});

test("parses adb track-devices length-prefixed frames", () => {
  const payload = "abc123\tdevice\n";
  const lenHex = payload.length.toString(16).padStart(4, "0");
  const chunk = Buffer.from(`${lenHex}${payload}00000008part`, "utf-8");

  const parsed = parseTrackDevicesFrames(chunk);
  assert.deepEqual(parsed.frames, [payload, ""]);
  assert.equal(parsed.rest.toString("utf-8"), "0008part");
});

test("parses scrcpy 4.1 camera FPS braces", () => {
  const output = [
    "[server] INFO: List of cameras:",
    "    --camera-id=0    (back, 4000x3000, fps={15, 23, 28, 30}, zoom-range=[1, 10])",
    "        - 1920x1080",
    "        - 1280x720",
    "    --camera-id=1    (front, 4656x3496, fps=[15, 30], zoom-range=[1, 10])",
    "        - 1920x1080",
  ].join("\r\n");

  assert.deepEqual(parseCameraSizes(output), {
    "0": { facing: "back", fps: ["15", "23", "28", "30"], resolutions: ["1920x1080", "1280x720"] },
    "1": { facing: "front", fps: ["15", "30"], resolutions: ["1920x1080"] },
  });
});

test("builds the Linux V4L2 command", () => {
  const result = buildScrcpyCommand({ cameraId: "0", resolution: "1920x1080", fps: "30" }, "linux", "/dev/video9");
  if (!result.success) assert.fail(result.error);

  assert.equal(result.output, "v4l2");
  assert.ok(result.args.includes("--v4l2-sink=/dev/video9"));
  assert.ok(result.args.includes("--no-window"));
  assert.ok(!result.args.some((arg) => arg.startsWith("--window-title=")));
});

test("builds the Windows OBS capture command", () => {
  const result = buildScrcpyCommand({
    cameraId: "1",
    resolution: "1920x1080",
    fps: "30",
    serial: "abc123",
    quality: "medium",
    mirror: "on",
    rotation: "90",
    zoom: "2x",
  }, "win32");
  if (!result.success) assert.fail(result.error);

  assert.equal(result.output, "obs");
  assert.equal(result.outputDevice, "OBS Virtual Camera");
  assert.ok(result.args.includes(`--window-title=${WINDOWS_CAPTURE_TITLE}`));
  assert.ok(result.args.includes("--window-borderless"));
  assert.ok(result.args.includes("--video-bit-rate=8M"));
  assert.ok(result.args.includes("--serial=abc123"));
  assert.ok(result.args.includes("--capture-orientation=flip90"));
  assert.ok(result.args.includes("--crop=960:540:480:270"));
  assert.ok(!result.args.some((arg) => arg.startsWith("--v4l2-sink=")));
});

test("rejects malformed stream options", () => {
  assert.deepEqual(
    buildScrcpyCommand({ cameraId: "0", resolution: "full-hd", fps: "30" }, "win32"),
    { success: false, error: "Invalid resolution" },
  );
  assert.deepEqual(
    buildScrcpyCommand({ cameraId: "0", resolution: "1920x1080", fps: "0" }, "win32"),
    { success: false, error: "Invalid frame rate" },
  );
});

test("validates IPC stream options", () => {
  assert.equal(isStartStreamOptions({ cameraId: "0", resolution: "1920x1080", fps: "30", quality: "medium" }), true);
  assert.equal(isStartStreamOptions({ cameraId: "0", resolution: "3840x2160", fps: "30", quality: "max", videoCodec: "h265" }), true);
  assert.equal(isStartStreamOptions({ cameraId: "0", resolution: "1920x1080", fps: "30", quality: "maximum" }), false);
  assert.equal(isStartStreamOptions(null), false);
});

test("overrides hardcoded 60fps encoder frame-rate for 4K streams and supports h265", () => {
  const h264Uhd = buildScrcpyCommand({ cameraId: "0", resolution: "3840x2160", fps: "30", quality: "ultra" }, "linux", "/dev/video9");
  if (!h264Uhd.success) assert.fail(h264Uhd.error);
  assert.ok(h264Uhd.args.includes("--video-codec=h264"));
  assert.ok(h264Uhd.args.includes("--video-codec-options=frame-rate=30"));
  assert.ok(h264Uhd.args.includes("--video-bit-rate=32M"));

  const hevcUhd = buildScrcpyCommand({ cameraId: "0", resolution: "3840x2160", fps: "30", quality: "max", videoCodec: "h265" }, "linux", "/dev/video9");
  if (!hevcUhd.success) assert.fail(hevcUhd.error);
  assert.ok(hevcUhd.args.includes("--video-codec=h265"));
  assert.ok(hevcUhd.args.includes("--video-codec-options=frame-rate=30"));
  assert.ok(hevcUhd.args.includes("--video-bit-rate=50M"));
});

test("classifies actionable scrcpy startup failures", () => {
  assert.equal(
    describeStartupFailure("ERROR: camera device is already in use", "fallback"),
    "The selected phone camera is already in use by another app. Close any camera or video-call app on your phone (or switch lenses) and try again.",
  );
  assert.equal(
    describeStartupFailure("ERROR: video encoder failed", "fallback"),
    "The phone could not start its video encoder. Try 1280x720 at 30 fps or switch to another camera lens.",
  );
  assert.equal(describeStartupFailure("unknown failure", "fallback"), "fallback");
});

test("recognizes owned Linux scrcpy camera processes", () => {
  assert.equal(isScrcpyCommandLine("/usr/local/bin/scrcpy --video-source=camera --no-window"), true);
  assert.equal(isScrcpyCommandLine('"C:\\Program Files\\Camio\\resources\\bin\\scrcpy.exe" --video-source=camera'), true);
  assert.equal(isScrcpyCommandLine("/usr/bin/other --video-source=camera"), false);
  assert.equal(isScrcpyCommandLine("/usr/local/bin/scrcpy --video-source=display"), false);
});

test("requires platform-specific scrcpy readiness markers", () => {
  assert.equal(isStartupReadyLog("INFO: Renderer: direct3d\nINFO: Texture: 1920x1080", "win32"), true);
  assert.equal(isStartupReadyLog("INFO: Renderer: direct3d", "win32"), false);
  assert.equal(isStartupReadyLog("INFO: V4L2 sink started to device: /dev/video9", "linux"), true);
  assert.equal(isStartupReadyLog("INFO: Device connected", "win32"), false);
});

test("accepts a live scrcpy process when its readiness log is delayed", () => {
  assert.equal(shouldAcceptStartupTimeout(null, false), true);
  assert.equal(shouldAcceptStartupTimeout(1, false), false);
  assert.equal(shouldAcceptStartupTimeout(null, true), false);
});

test("includes an unknown scrcpy error in the startup response", () => {
  assert.equal(
    describeStartupFailure("INFO: connected\nERROR: Failed to open output device\n", "startup failed"),
    "startup failed: ERROR: Failed to open output device",
  );
});

test("parses resolved IPv4 wireless ADB mDNS endpoints", () => {
  const output = [
    "+;wlo1;IPv4;adb-a4553ca1-uakiiy;_adb-tls-connect._tcp;local",
    "=;wlo1;IPv4;adb-a4553ca1-uakiiy;_adb-tls-connect._tcp;local;Android.local;192.168.1.7;43205;\"v=ADB_SECURE_SERVICE_VERSION\"",
    "=;wlo1;IPv6;adb-a4553ca1-uakiiy;_adb-tls-connect._tcp;local;Android.local;fe80::1;43205;\"v=ADB_SECURE_SERVICE_VERSION\"",
    "=;wlo1;IPv4;adb-a4553ca1-uakiiy;_adb-tls-connect._tcp;local;Android.local;192.168.1.7;43205;\"v=ADB_SECURE_SERVICE_VERSION\"",
  ].join("\n");

  assert.deepEqual(parseMdnsAdbConnectServices(output), [
    { ip: "192.168.1.7", port: "43205" },
  ]);
});

test("validates options before restarting stream", async () => {
  assert.deepEqual(
    await restartStream({ cameraId: "0", resolution: "bad", fps: "30" }),
    { success: false, error: "Invalid resolution" },
  );
  assert.equal(await stopStreamAsync(), false);
});

test("supports continuous zoom slider values and live effect validation", () => {
  assert.equal(parseZoomFactor("1.0x"), 1);
  assert.equal(parseZoomFactor("2.5x"), 2.5);
  assert.equal(parseZoomFactor("4.0x"), 4);
  assert.equal(parseZoomFactor("4.5x"), null);
  assert.equal(isStartStreamOptions({ cameraId: "0", resolution: "1920x1080", fps: "30", zoom: "2.3x" }), true);
  assert.equal(isLiveEffectsOptions({ zoom: "1.7x", mirror: "on", rotation: "90" }), true);
  assert.equal(isLiveEffectsOptions({ zoom: "0.5x" }), false);

  const cmd = buildScrcpyCommand({ cameraId: "0", resolution: "1920x1080", fps: "30", zoom: "2.5x" }, "linux", "/dev/video0");
  if (!cmd.success) assert.fail(cmd.error);
  assert.ok(cmd.args.includes("--crop=768:432:576:324"));
});

test("validates Phase 1 image tuning and Phase 2 camera control commands", () => {
  assert.equal(isLiveEffectsOptions({ brightness: 20, contrast: 1.25, saturation: 1.1, toneBoost: 0.4 }), true);
  assert.equal(isLiveEffectsOptions({ brightness: 120 }), false);
  assert.equal(isLiveEffectsOptions({ contrast: 3.0 }), false);

  assert.equal(isValidCameraControlCommand("CAPS"), true);
  assert.equal(isValidCameraControlCommand("AF_MODE", "continuous"), true);
  assert.equal(isValidCameraControlCommand("AF_MODE", "bogus"), false);
  assert.equal(isValidCameraControlCommand("FOCUS_LOCK", "1"), true);
  assert.equal(isValidCameraControlCommand("FOCUS_DIST", "5.5"), true);
  assert.equal(isValidCameraControlCommand("EV", "-4"), true);
  assert.equal(isValidCameraControlCommand("HDR", "1"), true);
  assert.equal(isValidCameraControlCommand("UNKNOWN", "1"), false);
});

test("parses multi-lens camera metadata, assigns lens labels, and deduplicates HAL clones", () => {
  const output = [
    "[server] INFO: List of cameras:",
    "    --camera-id=0    (back, 4624x3472, fps={15, 20, 30}, zoom-range=[1, 10], focal=5.43mm, eq35=26mm, min-focus=10.0)",
    "        - 1920x1080",
    "    --camera-id=1    (front, 2592x1940, fps={15, 30}, zoom-range=[1, 10], focal=3.14mm, eq35=27mm, min-focus=0.0)",
    "        - 1920x1080",
    "    --camera-id=20    (back, 1600x1200, fps={15, 30}, zoom-range=[1, 10], focal=1.94mm, eq35=25mm, min-focus=0.0)",
    "        - 1600x1200",
    "    --camera-id=21    (back, 3264x2448, fps={15, 30}, zoom-range=[1, 10], focal=1.66mm, eq35=16mm, min-focus=0.0)",
    "        - 1920x1080",
    "    --camera-id=22    (back, 1600x1200, fps={15, 30}, zoom-range=[1, 10], focal=1.94mm, eq35=25mm, min-focus=50.0)",
    "        - 1600x1200",
    "    --camera-id=23    (back, 4000x3000, fps={15, 30}, zoom-range=[1, 10], focal=12.00mm, eq35=70mm, min-focus=4.0)",
    "        - 1920x1080",
    "    --camera-id=61    (back, 4624x3472, fps={15, 20, 30}, zoom-range=[1, 10], focal=5.43mm, eq35=26mm, min-focus=10.0, logical=[0, 20])",
    "        - 1920x1080",
    "    --camera-id=100    (back, 4624x3472, fps={15, 20, 30}, zoom-range=[1, 10], focal=5.43mm, eq35=26mm, min-focus=10.0)",
    "        - 1920x1080",
  ].join("\n");

  const parsed = parseCameraSizes(output);
  assert.deepEqual(Object.keys(parsed), ["0", "1", "20", "21", "22", "23", "61"]);
  assert.equal(parsed["0"].label, "Main (26mm)");
  assert.equal(parsed["1"].label, "Main (27mm)");
  assert.equal(parsed["20"].label, "Aux (25mm)");
  assert.equal(parsed["21"].label, "Ultrawide (16mm)");
  assert.equal(parsed["22"].label, "Macro (25mm)");
  assert.equal(parsed["23"].label, "Telephoto (70mm)");
  assert.equal(parsed["61"].label, "Multi [0,20] (26mm)");
  assert.deepEqual(parsed["61"].logical, ["0", "20"]);
});

function encodeDnsName(name: string): Buffer {
  const parts = name.split(".").filter(Boolean);
  const chunks = parts.map((p) => Buffer.concat([Buffer.from([p.length]), Buffer.from(p, "utf-8")]));
  chunks.push(Buffer.from([0]));
  return Buffer.concat(chunks);
}

test("generates ADB QR pairing credentials and parses pairing mDNS endpoints", async () => {
  const creds = generateQrPairingCredentials();
  assert.match(creds.serviceName, /^camio-[0-9a-f]{8}$/);
  assert.match(creds.password, /^\d{6}$/);
  assert.equal(creds.payload, `WIFI:T:ADB;S:${creds.serviceName};P:${creds.password};;`);

  assert.deepEqual(
    parseMdnsAdbPairingServices(
      `=;wlo1;IPv4;${creds.serviceName};_adb-tls-pairing._tcp;local;Android.local;192.168.1.5;39481;"v=1"`,
    ),
    [{ instance: creds.serviceName, ip: "192.168.1.5", port: "39481" }],
  );

  assert.deepEqual(
    parseAdbMdnsServicesOutput(
      `${creds.serviceName}\t_adb-tls-pairing._tcp.\t192.168.1.5:39481\nother\t_adb-tls-connect._tcp.\t192.168.1.5:42001\n`,
      "_adb-tls-pairing._tcp",
    ),
    [{ instance: creds.serviceName, ip: "192.168.1.5", port: "39481" }],
  );

  // Build a minimal DNS-SD packet with 1 SRV record (port 41234) and 1 A record (192.168.1.9).
  const header = Buffer.alloc(12);
  header.writeUInt16BE(2, 6); // ANCOUNT = 2
  const srvName = encodeDnsName(`${creds.serviceName}._adb-tls-pairing._tcp.local`);
  const targetName = encodeDnsName("Android.local");
  const srvMeta = Buffer.alloc(10);
  srvMeta.writeUInt16BE(33, 0); // SRV
  srvMeta.writeUInt16BE(1, 2);
  srvMeta.writeUInt16BE(6 + targetName.length, 8);
  const srvBody = Buffer.alloc(6);
  srvBody.writeUInt16BE(41234, 4);

  const aMeta = Buffer.alloc(10);
  aMeta.writeUInt16BE(1, 0); // A
  aMeta.writeUInt16BE(1, 2);
  aMeta.writeUInt16BE(4, 8);
  const aBody = Buffer.from([192, 168, 1, 9]);

  const packet = Buffer.concat([header, srvName, srvMeta, srvBody, targetName, targetName, aMeta, aBody]);
  assert.deepEqual(parseMdnsPairingPacket(packet, "10.0.0.1"), [
    { instance: creds.serviceName, ip: "192.168.1.9", port: "41234" },
  ]);

  const started = await startQrPairing();
  assert.equal(started.phase, "waiting");
  assert.ok(started.qrDataUrl?.startsWith("data:image/png;base64,"));
  assert.equal(getQrPairingStatus().sessionId, started.sessionId);
  const cancelled = cancelQrPairing();
  assert.equal(cancelled.phase, "cancelled");
  assert.equal(getQrPairingStatus().phase, "idle");
});

test("parses high-speed 60fps+ options and PTR targets for mDNS discovery", () => {
  const output = [
    "[server] INFO: List of cameras:",
    "    --camera-id=0    (back, 4000x3000, fps={15, 30, 60})",
    "        - 1920x1080",
    "        - 1280x720",
    "      High speed capture (--camera-high-speed):",
    "        - 1920x1080 (fps={60, 120})",
    "        - 1280x720 (fps={120, 240})",
  ].join("\n");

  const parsed = parseCameraSizes(output);
  assert.deepEqual(parsed["0"].fps, ["15", "30", "60"]);
  assert.deepEqual(parsed["0"].highSpeedFps, {
    "1920x1080": ["60", "120"],
    "1280x720": ["120", "240"],
  });

  const cmd = buildScrcpyCommand({ cameraId: "0", resolution: "1920x1080", fps: "120", highSpeed: true }, "linux", "/dev/video0");
  if (!cmd.success) assert.fail(cmd.error);
  assert.ok(cmd.args.includes("--camera-high-speed"));
  assert.ok(cmd.args.includes("--camera-fps=120"));

  const cmd60ViaHs = buildScrcpyCommand(
    { cameraId: "0", resolution: "1920x1080", fps: "60", captureFps: "120", highSpeed: true },
    "linux",
    "/dev/video0",
  );
  if (!cmd60ViaHs.success) assert.fail(cmd60ViaHs.error);
  assert.ok(cmd60ViaHs.args.includes("--camera-high-speed"));
  assert.ok(cmd60ViaHs.args.includes("--camera-fps=120"));
  assert.ok(cmd60ViaHs.args.includes("--max-fps=60"));

  // Build PTR-only mDNS packet and verify ptrTargets extraction.
  const ptrHeader = Buffer.alloc(12);
  ptrHeader.writeUInt16BE(1, 6); // ANCOUNT = 1
  const ptrOwner = encodeDnsName("_adb-tls-pairing._tcp.local");
  const ptrTarget = encodeDnsName("camio-12345678._adb-tls-pairing._tcp.local");
  const ptrMeta = Buffer.alloc(10);
  ptrMeta.writeUInt16BE(12, 0); // PTR
  ptrMeta.writeUInt16BE(1, 2);
  ptrMeta.writeUInt16BE(ptrTarget.length, 8);
  const ptrPkt = Buffer.concat([ptrHeader, ptrOwner, ptrMeta, ptrTarget]);
  const details = parseMdnsServicePacketDetails(ptrPkt, "192.168.1.5", "_adb-tls-pairing");
  assert.deepEqual(details.endpoints, []);
  assert.deepEqual(details.ptrTargets, ["camio-12345678._adb-tls-pairing._tcp.local"]);

  // Cross-packet A + SRV resolution and loopback fallbackIp rejection.
  const knownHosts = new Map<string, string>();
  const hostName = encodeDnsName("phone.local");
  const aHdr = Buffer.alloc(12);
  aHdr.writeUInt16BE(1, 6);
  const aMeta = Buffer.alloc(10);
  aMeta.writeUInt16BE(1, 0); // A
  aMeta.writeUInt16BE(1, 2);
  aMeta.writeUInt16BE(4, 8);
  const aPkt = Buffer.concat([aHdr, hostName, aMeta, Buffer.from([192, 168, 1, 77])]);

  const srvHdr = Buffer.alloc(12);
  srvHdr.writeUInt16BE(1, 6);
  const srvOwner = encodeDnsName("camio-12345678._adb-tls-pairing._tcp.local");
  const srvPayload = Buffer.concat([Buffer.from([0, 0, 0, 0, 0xe7, 0x0f]), hostName]); // port 59151
  const srvMeta = Buffer.alloc(10);
  srvMeta.writeUInt16BE(33, 0); // SRV
  srvMeta.writeUInt16BE(1, 2);
  srvMeta.writeUInt16BE(srvPayload.length, 8);
  const srvPkt = Buffer.concat([srvHdr, srvOwner, srvMeta, srvPayload]);

  // Without knownHosts and with loopback fallbackIp, SRV-only packet is ignored.
  assert.deepEqual(parseMdnsServicePacketDetails(srvPkt, "127.0.0.1", "_adb-tls-pairing").endpoints, []);
  // With knownHosts populated from packet 1, packet 2 resolves to 192.168.1.77:59151.
  parseMdnsServicePacketDetails(aPkt, "127.0.0.1", "_adb-tls-pairing", knownHosts);
  assert.deepEqual(parseMdnsServicePacketDetails(srvPkt, "127.0.0.1", "_adb-tls-pairing", knownHosts).endpoints, [
    { instance: "camio-12345678", ip: "192.168.1.77", port: "59151" },
  ]);
});

test("filters unstreamable 0-resolution cameras and classifies frame/high-speed errors", () => {
  const output = [
    "[server] INFO: List of cameras:",
    "    --camera-id=0    (back, 4624x3472, fps={15, 30})",
    "        - 1920x1080",
    "    --camera-id=99   (back, 640x480, fps={30})",
    "        (none)",
  ].join("\n");
  const parsed = parseCameraSizes(output);
  assert.deepEqual(Object.keys(parsed), ["0"]);

  assert.equal(
    describeStartupFailure("[server] ERROR: Camera failed to produce frames", "fallback"),
    "The phone camera failed to produce video frames. Try lowering the resolution (e.g. 1280x720), switching to 30 fps, or toggling Wireless debugging.",
  );
  assert.equal(
    describeStartupFailure("[server] ERROR: Video encoding error", "fallback"),
    "The phone video encoder failed for this camera/resolution. Try 1280x720 at 30 fps or switch to another lens.",
  );
  assert.equal(
    describeStartupFailure("ERROR: High speed mode not supported", "fallback"),
    "High-speed mode is not supported for this camera or resolution. Disable High-Speed mode or choose a supported FPS/resolution.",
  );
});

test("persists and clears last wireless connection with validation", () => {
  const dir = mkdtempSync(join(tmpdir(), "camio-conn-"));
  try {
    const paths = getStatePaths("linux", {}, dir);
    assert.equal(getLastConnection(paths), null);

    saveLastConnection({ ip: "192.168.1.42", port: "41234", model: "Pixel 7" }, paths);
    const saved = getLastConnection(paths);
    assert.equal(saved?.ip, "192.168.1.42");
    assert.equal(saved?.port, "41234");
    assert.equal(saved?.model, "Pixel 7");

    // Preserves model when reconnecting to same ip:port without model
    saveLastConnection({ ip: " 192.168.1.42 ", port: "41234" }, paths);
    assert.equal(getLastConnection(paths)?.model, "Pixel 7");

    // Ignores invalid port
    saveLastConnection({ ip: "192.168.1.99", port: "70000" }, paths);
    assert.equal(getLastConnection(paths)?.ip, "192.168.1.42");

    clearLastConnection(paths);
    assert.equal(getLastConnection(paths), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("parses no-permissions USB debugging state and validates adbConnectDetailed inputs", () => {
  const devices = parseAdbDevices([
    "List of devices attached",
    "usb123 no permissions (verify udev rules)",
    "usb456 offline usb:1-2",
  ].join("\n"));
  assert.deepEqual(devices, [
    { serial: "usb123", state: "no permissions", type: "USB", model: undefined },
    { serial: "usb456", state: "offline", type: "USB", model: undefined },
  ]);

  const badIp = adbConnectDetailed("   ", "5555");
  assert.equal(badIp.success, false);
  assert.match(badIp.error ?? "", /valid ip/i);

  const badPort = adbConnectDetailed("192.168.1.10", "99999");
  assert.equal(badPort.success, false);
  assert.match(badPort.error ?? "", /valid port/i);
});

test("validates TAP_FOCUS and METERING_RESET camera control commands", () => {
  assert.equal(isValidCameraControlCommand("TAP_FOCUS", "0.5 0.5"), true);
  assert.equal(isValidCameraControlCommand("TAP_FOCUS", "0 1"), true);
  assert.equal(isValidCameraControlCommand("TAP_FOCUS", "1.2 0.5"), false);
  assert.equal(isValidCameraControlCommand("TAP_FOCUS", "-0.1 0.5"), false);
  assert.equal(isValidCameraControlCommand("TAP_FOCUS", "0.5"), false);
  assert.equal(isValidCameraControlCommand("TAP_FOCUS"), false);
  assert.equal(isValidCameraControlCommand("METERING_RESET"), true);
});

test("detects camera-in-use errors and parses active camera client packages", () => {
  assert.equal(isCameraInUseError("ERROR: CameraAccessException: CAMERA_IN_USE (4)"), true);
  assert.equal(isCameraInUseError("ERROR: MAX_CAMERAS_IN_USE (5): Too many cameras open"), true);
  assert.equal(isCameraInUseError("ERROR: Camera is busy"), true);
  assert.equal(isCameraInUseError("ERROR: Video encoding error"), false);

  const dumpsysActive = `
== Service dump: ==
Active Camera Clients:
[
  Client[0]:
    Package Name: com.android.camera
    PID: 12345
  Client[1]:
    Package Name: com.android.systemui
]
Event log:
  12-16 21:50:00 CONNECT device 0 client for package com.whatsapp
`;
  assert.deepEqual(parseActiveCameraPackages(dumpsysActive), ["com.android.camera"]);

  const dumpsysEventFallback = `
No active camera clients.
Event log:
  12-16 21:48:00 CONNECT device 0 client for package com.android.camera
  12-16 21:49:00 DISCONNECT device 0 client for package com.android.camera
  12-16 21:50:00 CONNECT device 0 client for package com.whatsapp
`;
  assert.deepEqual(parseActiveCameraPackages(dumpsysEventFallback), ["com.whatsapp"]);

  const dumpsysProtectedPrefix = `
Active Camera Clients:
  Client: android.hardware.camera2
  Package Name: com.sec.android.app.camera
`;
  assert.deepEqual(parseActiveCameraPackages(dumpsysProtectedPrefix), ["com.sec.android.app.camera"]);

  assert.match(describeStartupFailure("error: device offline", "Failed"), /offline/i);
  assert.match(describeStartupFailure("error: device not found", "Failed"), /disconnected/i);
  assert.match(describeStartupFailure("ERROR: Could not open v4l2 device /dev/video0: Device or resource busy", "Failed"), /virtual webcam device is busy/i);
  assert.match(describeStartupFailure("ERROR: adb forward error: address already in use", "Failed"), /port forwarding failed/i);
});

test("parses wireless endpoints and measures real-time TCP latency", async () => {
  assert.deepEqual(parseWirelessEndpoint("192.168.1.42:41234"), { host: "192.168.1.42", port: 41234 });
  assert.deepEqual(parseWirelessEndpoint("[::1]:5555"), { host: "::1", port: 5555 });
  assert.equal(parseWirelessEndpoint("192.168.1.42:70000"), null);
  assert.equal(parseWirelessEndpoint("R58M123456A"), null);
  assert.equal(parseWirelessEndpoint("adb-123._adb-tls-connect._tcp"), null);

  const usbResult = await measureWirelessLatency("R58M123456A", 300);
  assert.deepEqual(usbResult, { latencyMs: null, method: "unavailable" });

  const server = createServer((socket) => socket.end());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const okResult = await measureWirelessLatency(`127.0.0.1:${address.port}`, 1000);
    assert.equal(okResult.method, "tcp");
    assert.equal(typeof okResult.latencyMs, "number");
    assert.ok((okResult.latencyMs ?? 0) >= 1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  const closedPortResult = await measureWirelessLatency("127.0.0.1:1", 200);
  assert.equal(closedPortResult.method, "tcp");
  assert.equal(closedPortResult.latencyMs, null);
});

test("rejects zero or sub-16px resolutions in buildScrcpyCommand", () => {
  const zeroRes = buildScrcpyCommand({ cameraId: "0", resolution: "0x0", fps: "30" }, "linux", "/dev/video6");
  assert.equal(zeroRes.success, false);
  const tinyRes = buildScrcpyCommand({ cameraId: "0", resolution: "8x8", fps: "30" }, "linux", "/dev/video6");
  assert.equal(tinyRes.success, false);
});

test("validates stayAwake and turnScreenOff stream options", () => {
  assert.equal(
    isStartStreamOptions({ cameraId: "0", resolution: "1920x1080", fps: "30", stayAwake: true, turnScreenOff: false }),
    true,
  );
  assert.equal(
    isStartStreamOptions({ cameraId: "0", resolution: "1920x1080", fps: "30", stayAwake: "yes" }),
    false,
  );
  assert.equal(
    isStartStreamOptions({ cameraId: "0", resolution: "1920x1080", fps: "30", turnScreenOff: 1 }),
    false,
  );
});

test("validates Camo studio FX options (pan, WB, gamma, sharpness, LUT, privacy, bokeh, spotlight, overlay)", () => {
  assert.equal(
    isLiveEffectsOptions({
      panX: 0.5,
      panY: -0.5,
      temperature: 20,
      tint: -15,
      gamma: 1.2,
      sharpness: 0.8,
      lut: "teal_orange",
      lutStrength: 0.75,
      privacy: true,
      bokeh: 0.6,
      spotlight: 0.4,
      faceX: 0.1,
      faceY: -0.2,
      overlayMode: "lower_third",
      overlayText: "Alex Rivera - Host",
    }),
    true,
  );
  assert.equal(isLiveEffectsOptions({ panX: 1.5 }), false);
  assert.equal(isLiveEffectsOptions({ temperature: 80 }), false);
  assert.equal(isLiveEffectsOptions({ lut: "unknown_lut" }), false);
  assert.equal(isLiveEffectsOptions({ overlayMode: "invalid" }), false);
  assert.equal(isLiveEffectsOptions({ bokeh: 2.0 }), false);
  assert.equal(isLiveEffectsOptions({ aspectRatio: "16:9" }), true);
  assert.equal(isLiveEffectsOptions({ aspectRatio: "4:3" }), true);
  assert.equal(isLiveEffectsOptions({ aspectRatio: "1:1" }), true);
  assert.equal(isLiveEffectsOptions({ aspectRatio: "9:16" }), true);
  assert.equal(isLiveEffectsOptions({ aspectRatio: "21:9" }), false);
});

test("parses battery temperature and thermalservice throttling status", () => {
  const bat = parseBatteryDump("  level: 84\n  status: 2\n  temperature: 392\n");
  assert.deepEqual(bat, { level: 84, charging: true, temperatureC: 39.2 });

  const batNoTemp = parseBatteryDump("  level: 50\n  status: 3\n");
  assert.deepEqual(batNoTemp, { level: 50, charging: false });

  assert.deepEqual(parseThermalServiceDump("Current thermal status: 2"), { thermalStatus: 2 });
  assert.deepEqual(parseThermalServiceDump("mStatus=THERMAL_STATUS_SEVERE"), { thermalStatus: 3 });
  assert.deepEqual(parseThermalServiceDump("no thermal info"), { thermalStatus: null });

  assert.equal(classifyThermalLevel(36.0, 0).level, "normal");
  assert.equal(classifyThermalLevel(40.5, 0).level, "warm");
  assert.equal(classifyThermalLevel(43.2, 0).level, "hot");
  assert.equal(classifyThermalLevel(45.1, 0).level, "critical");
  assert.equal(classifyThermalLevel(37.0, 3).level, "critical");
});

test("evaluates Thermal Guard step-down ladder with hysteresis and cooldown", () => {
  const state = createThermalGuardState();
  const baseInput = {
    thermalStatus: 0,
    actualFps: 60,
    targetFps: 60,
    droppedFrames: 0,
    currentResolution: "1920x1080",
    availableResolutions: ["3840x2160", "1920x1080", "1280x720"],
    availableFps: ["24", "30", "60"],
    currentQuality: "ultra" as const,
  };

  // Tier 1: warm device with screen on -> turns screen off immediately without restarting
  const d1 = evaluateThermalGuard(state, { ...baseInput, temperatureC: 40.5, turnScreenOff: false, nowMs: 10_000 });
  assert.equal(d1.action, "screen-off");

  // First hot reading -> waits for sustained 2nd reading
  const d2 = evaluateThermalGuard(state, { ...baseInput, temperatureC: 43.4, turnScreenOff: true, nowMs: 70_000 });
  assert.equal(d2.action, "none");

  // Second consecutive hot reading -> Tier 2 steps down 60fps ultra -> 30fps high, keeps 1920x1080
  const d3 = evaluateThermalGuard(state, { ...baseInput, temperatureC: 43.6, turnScreenOff: true, nowMs: 78_000 });
  assert.equal(d3.action, "restart");
  if (d3.action === "restart") {
    assert.equal(d3.tier, 2);
    assert.equal(d3.resolution, "1920x1080");
    assert.equal(d3.fps, "30");
    assert.equal(d3.quality, "high");
  }

  // Cooldown prevents immediate subsequent restart even if critical
  const d4 = evaluateThermalGuard(state, {
    ...baseInput,
    temperatureC: 45.5,
    targetFps: 30,
    currentQuality: "high",
    turnScreenOff: true,
    nowMs: 90_000,
  });
  assert.equal(d4.action, "none");

  // After 60s cooldown + 2nd critical reading -> Tier 3 steps down to 1280x720 low
  const d5 = evaluateThermalGuard(state, {
    ...baseInput,
    temperatureC: 45.5,
    targetFps: 30,
    currentQuality: "high",
    turnScreenOff: true,
    nowMs: 145_000,
  });
  assert.equal(d5.action, "restart");
  if (d5.action === "restart") {
    assert.equal(d5.tier, 3);
    assert.equal(d5.resolution, "1280x720");
    assert.equal(d5.quality, "low");
  }
});

test("keeps camio-fx alive across resolution step-downs and active consumers", () => {
  const base = {
    platform: "linux" as NodeJS.Platform,
    hasFxProcess: true,
    hasRawDevice: true,
    hasFxBinary: true,
    currentResolution: "1920x1080",
    nextResolution: "1920x1080",
    hasConsumers: false,
  };

  assert.equal(shouldKeepFxOnRestart(base), true);
  assert.equal(shouldKeepFxOnRestart({ ...base, nextResolution: "1280x720" }), true);
  assert.equal(
    shouldKeepFxOnRestart({
      ...base,
      currentResolution: "1280x720",
      nextResolution: "1920x1080",
      hasConsumers: true,
    }),
    true,
  );
  assert.equal(
    shouldKeepFxOnRestart({
      ...base,
      currentResolution: "1280x720",
      nextResolution: "1920x1080",
      hasConsumers: false,
    }),
    false,
  );
  assert.equal(shouldKeepFxOnRestart({ ...base, platform: "win32", hasConsumers: true }), false);
  assert.equal(shouldKeepFxOnRestart({ ...base, hasFxProcess: false, hasConsumers: true }), false);
});
