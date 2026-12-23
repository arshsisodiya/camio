import { serve } from "bun";
import { join } from "path";
import { readFileSync } from "fs";
import {
  getDevices,
  getCameraSizes,
  startStream,
  stopStream,
  isRunning,
  getCurrentConfig,
  adbConnectDetailed,
  adbPair,
  adbDisconnect,
  getLastConnection,
  clearLastConnection,
  startQrPairing,
  getQrPairingStatus,
  cancelQrPairing,
  isStartStreamOptions,
  watchAdbDevices,
  measureWirelessLatency,
} from "../utils";

const PORT = 3847;
const HOST = "localhost";

// Get the directory where this script is located
const scriptDir = import.meta.dir;

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function htmlResponse(content: string): Response {
  return new Response(content, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

function hasStringFields(value: unknown, fields: string[]): value is Record<string, string> {
  if (typeof value !== "object" || value === null) return false;
  return fields.every((field) => typeof Reflect.get(value, field) === "string");
}

async function handleRequest(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;
  const method = req.method;

  // Serve static files
  if (path === "/icon.png") {
    try {
      const iconPath = join(scriptDir, "..", "..", "icon.png");
      const iconBytes = readFileSync(iconPath);
      return new Response(iconBytes, { headers: { "Content-Type": "image/png" } });
    } catch {
      return new Response("icon.png not found", { status: 404 });
    }
  }
  if (path === "/" || path === "/index.html") {
    try {
      const htmlPath = join(scriptDir, "index.html");
      const html = readFileSync(htmlPath, "utf-8");
      return htmlResponse(html);
    } catch (e) {
      return new Response("index.html not found", { status: 404 });
    }
  }

  // API endpoints
  if (path.startsWith("/api/")) {
    const apiPath = path.replace("/api", "");

    // GET /api/devices - List connected devices
    if (apiPath === "/devices" && method === "GET") {
      const devices = getDevices();
      return jsonResponse({ devices });
    }

    // GET /api/devices/stream - SSE stream for instant device changes
    if (apiPath === "/devices/stream" && method === "GET") {
      let stopWatcher: (() => void) | null = null;
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        start(controller) {
          stopWatcher = watchAdbDevices((devices) => {
            try {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify({ devices })}\n\n`));
            } catch {
              stopWatcher?.();
              stopWatcher = null;
            }
          });
        },
        cancel() {
          stopWatcher?.();
          stopWatcher = null;
        },
      });
      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          "Connection": "keep-alive",
        },
      });
    }

    // GET /api/cameras?serial=... - Get camera info for device
    if (apiPath === "/cameras" && method === "GET") {
      const serial = url.searchParams.get("serial") || undefined;
      const cameras = getCameraSizes(serial);
      return jsonResponse({ cameras });
    }

    // GET /api/status - Get stream status
    if (apiPath === "/status" && method === "GET") {
      const pid = isRunning();
      const config = getCurrentConfig();
      return jsonResponse({
        running: pid !== null,
        pid,
        config,
      });
    }

    // POST /api/start - Start stream
    if (apiPath === "/start" && method === "POST") {
      try {
        const body: unknown = await req.json();
        if (!isStartStreamOptions(body)) {
          return jsonResponse({ success: false, error: "Invalid stream options" }, 400);
        }
        const result = await startStream(body);
        return jsonResponse(result, result.success ? 200 : 400);
      } catch (e) {
        return jsonResponse({ success: false, error: String(e) }, 400);
      }
    }

    // POST /api/stop - Stop stream
    if (apiPath === "/stop" && method === "POST") {
      const stopped = stopStream();
      return jsonResponse({ success: stopped });
    }

    // GET /api/last-connection - Get last wireless connection
    if (apiPath === "/last-connection" && method === "GET") {
      return jsonResponse({ connection: getLastConnection() });
    }

    // DELETE /api/last-connection - Clear last wireless connection
    if (apiPath === "/last-connection" && method === "DELETE") {
      clearLastConnection();
      return jsonResponse({ success: true });
    }

    // POST /api/connect - Connect to device over WiFi
    if (apiPath === "/connect" && method === "POST") {
      try {
        const body: unknown = await req.json();
        if (!hasStringFields(body, ["ip", "port"])) {
          return jsonResponse({ success: false, error: "Invalid connection details" }, 400);
        }
        const result = adbConnectDetailed(body.ip, body.port);
        return jsonResponse(result);
      } catch (e) {
        return jsonResponse({ success: false, error: String(e) }, 400);
      }
    }

    // POST /api/pair - Pair with device
    if (apiPath === "/pair" && method === "POST") {
      try {
        const body: unknown = await req.json();
        if (!hasStringFields(body, ["ip", "port", "code"])) {
          return jsonResponse({ success: false, error: "Invalid pairing details" }, 400);
        }
        const success = adbPair(body.ip, body.port, body.code);
        return jsonResponse({ success });
      } catch (e) {
        return jsonResponse({ success: false, error: String(e) }, 400);
      }
    }

    // POST /api/pair/qr/start - Start QR pairing session
    if (apiPath === "/pair/qr/start" && method === "POST") {
      try {
        const status = await startQrPairing();
        return jsonResponse(status);
      } catch (e) {
        return jsonResponse({ phase: "error", message: String(e) }, 500);
      }
    }

    // GET /api/pair/qr/status - Poll QR pairing status
    if (apiPath === "/pair/qr/status" && method === "GET") {
      return jsonResponse(getQrPairingStatus());
    }

    // POST /api/pair/qr/cancel - Cancel QR pairing session
    if (apiPath === "/pair/qr/cancel" && method === "POST") {
      return jsonResponse(cancelQrPairing());
    }

    // POST /api/disconnect - Disconnect all wireless devices
    if (apiPath === "/disconnect" && method === "POST") {
      adbDisconnect();
      return jsonResponse({ success: true });
    }

    // GET /api/latency?serial=... - Measure wireless ADB latency
    if (apiPath === "/latency" && method === "GET") {
      const serial = url.searchParams.get("serial") || "";
      if (!serial.trim() || serial.length > 256) {
        return jsonResponse({ latencyMs: null, method: "unavailable", error: "Invalid device serial" }, 400);
      }
      const result = await measureWirelessLatency(serial);
      return jsonResponse(result);
    }

    return jsonResponse({ error: "Not found" }, 404);
  }

  return new Response("Not found", { status: 404 });
}

// Start server
console.log(`\n🎥 PopDroidCam GUI starting on http://${HOST}:${PORT}\n`);

const server = serve({
  port: PORT,
  hostname: HOST,
  fetch: handleRequest,
});

// Open browser
const openCmd = process.platform === "darwin" ? "open" : "xdg-open";
Bun.spawn([openCmd, `http://${HOST}:${PORT}`], {
  stdout: "ignore",
  stderr: "ignore",
});

console.log(`   Press Ctrl+C to stop\n`);
