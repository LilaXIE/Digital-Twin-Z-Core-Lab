import { execFile } from "node:child_process";
import { once } from "node:events";
import { connect } from "node:net";
import { WebSocket } from "ws";
import { monitor } from "./review-monitor.mjs";

const host = "127.0.0.1";
// Use separate ports so a production-like build never borrows the
// unbundled Vite dev session or its origin-locked visitor connection.
const built = process.argv.includes("--built");
const uiPort = built ? 5204 : 5202;
const bridgePort = built ? 8794 : 8792;
const origin = `http://${host}:${uiPort}`;
const url = `${origin}/twin.html?bridgePort=${bridgePort}&demo=0&lang=zh&bim=1`;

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
    throw new Error(`Unexpected page on port ${uiPort}.`);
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
      throw new Error(`Missing read-only handshake on port ${bridgePort}.`);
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
      const { createServer, preview } = await import("vite");
      const local = { host, port:uiPort, strictPort:true, open:false };
      if (built) vite = await preview({ preview:local });
      else {
        vite = await createServer({ server:local });
        await vite.listen();
      }
    }
    if (!hasMonitor) await once(monitor({ port: bridgePort, uiPort }), "listening");
  } catch (error) {
    await vite?.close();
    throw error;
  }
  console.log(url);
  if (process.argv.includes("--open")) openBrowser();
}

start().catch(error => {
  console.error(`ZB202 preview unavailable. Check local ports ${uiPort} and ${bridgePort}.`, error.message);
  process.exitCode = 1;
});
