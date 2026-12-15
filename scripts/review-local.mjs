import { execFile } from "node:child_process";
import { once } from "node:events";
import { connect } from "node:net";
import { WebSocket } from "ws";
import { monitor } from "./review-monitor.mjs";

const host = "127.0.0.1";
const uiPort = 5202;
const bridgePort = 8792;
const origin = `http://${host}:${uiPort}`;
const url = `${origin}/twin.html?bridgePort=${bridgePort}&demo=0&lang=zh#diagnostics`;

async function listening(port) {
  const socket = connect({ host, port });
  try {
    await once(socket, "connect", { signal: AbortSignal.timeout(3000) });
    return true;
  } catch (error) {
    if (error.code === "ECONNREFUSED") return false;
    throw error;
  } finally {
    socket.destroy();
  }
}

async function verifyTwin() {
  const response = await fetch(`${origin}/twin.html`, {
    redirect: "error", signal: AbortSignal.timeout(5000)
  });
  const html = await response.text();
  if (!response.ok || !html.includes("ZB202") || !html.includes('id="twin-canvas"')) {
    throw new Error("Unexpected page on port 5202.");
  }
}

async function verifyMonitor() {
  // Check the local greeting. Never request sensor data or wait for the upstream.
  const socket = new WebSocket(`ws://${host}:${bridgePort}`, {
    origin, maxPayload: 16384, handshakeTimeout: 3000
  });
  try {
    const [raw] = await once(socket, "message", { signal: AbortSignal.timeout(4000) });
    const greeting = JSON.parse(raw.toString());
    if (greeting.type !== "control-status" || greeting.readOnly !== true) {
      throw new Error("Missing read-only handshake on port 8792.");
    }
  } finally {
    socket.on("error", () => {});
    socket.terminate();
  }
}

function openBrowser() {
  const [command, ...args] = process.platform === "win32"
    ? ["rundll32.exe", "url.dll,FileProtocolHandler", url]
    : [process.platform === "darwin" ? "open" : "xdg-open", url];
  execFile(command, args, { windowsHide: true }, error => {
    if (error) console.warn("Please open the preview URL above in a browser.");
  });
}

async function start() {
  const [hasTwin, hasMonitor] = await Promise.all([listening(uiPort), listening(bridgePort)]);
  // Check both ports before starting anything. Never terminate another session.
  if (hasTwin) await verifyTwin();
  if (hasMonitor) await verifyMonitor();

  let vite;
  try {
    if (!hasTwin) {
      const { createServer } = await import("vite");
      vite = await createServer({ server: { host, port: uiPort, strictPort: true, open: false } });
      await vite.listen();
    }
    if (!hasMonitor) await once(monitor(), "listening");
  } catch (error) {
    await vite?.close();
    throw error;
  }
  console.log(url);
  if (process.argv.includes("--open")) openBrowser();
}

start().catch(error => {
  console.error("ZB202 preview unavailable. Check local ports 5202 and 8792.", error.message);
  process.exitCode = 1;
});
