import { execFile } from "node:child_process";
import { once } from "node:events";
import { connect } from "node:net";
import { existsSync,readFileSync } from "node:fs";
import { WebSocket } from "ws";
import { monitor } from "./review-monitor.mjs";

const host = "127.0.0.1";
// Use separate ports so a production-like build never borrows the
// unbundled Vite dev session or its origin-locked visitor connection.
const built = process.argv.includes("--built");
const activity = process.argv.includes("--activity");
const alternate = process.argv.includes("--candidate");
const uiPort = activity ? (built ? 5210 : 5211) : alternate ? (built ? 5208 : 5206) : (built ? 5204 : 5202);
const bridgePort = activity ? (built ? 8802 : 8803) : alternate ? (built ? 8800 : 8798) : (built ? 8794 : 8792);
const origin = `http://${host}:${uiPort}`;
const snapshot=new URL("../.cache/dispatch-review.json",import.meta.url);
const url = `${origin}/twin.html?bridgePort=${bridgePort}&demo=0&lang=zh&bim=1`+
  (activity?"&plan=1#ai":alternate?"#ai":"");

// Private review only. No telemetry in dist/, no remote/multi-origin access.
function attachReview(server) {
  server.middlewares.use((req,res,next)=>{
    if(req.url!=="/__zb-review/dispatch.json")return next();
    res.setHeader("Cache-Control","no-store");
    res.setHeader("Cross-Origin-Resource-Policy","same-origin");
    if(req.headers.host!==host+":"+uiPort || req.headers["sec-fetch-site"]!=="same-origin" ||
       (req.headers.origin && req.headers.origin!==origin) || req.method!=="GET"){
      res.writeHead(403).end();
      return;
    }
    if(!existsSync(snapshot)){res.writeHead(204).end();return;}
    res.setHeader("Content-Type","application/json");
    res.end(readFileSync(snapshot));
  });
}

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
      const plugins=[{name:"private-dispatch",configureServer:attachReview,configurePreviewServer:attachReview}];
      if (built) vite = await preview({ preview:local, plugins });
      else {
        vite = await createServer({ server:local, plugins });
        await vite.listen();
      }
    }
    if (!hasMonitor) await once(monitor({ port: bridgePort, uiPort, assistant:activity, prepare: !process.argv.includes("--no-prepare") }), "listening");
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
