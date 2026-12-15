// Start the same visitor transport as the full application, without sending
// credentials, queries or commands. Discard an incomplete burst and reconnect
// if importing the UI takes too long. No client-side telemetry persistence.
import { bridgeUrl } from "../../shared/bridge-url.js";

let prepared = null;

export function wantsDemo(params) {
  if (params.has("demo")) return params.get("demo") === "1";
  try { return window.sessionStorage.getItem("zb202-demo") === "on"; } catch { return false; }
}

export function prepareBridge() {
  if (prepared || wantsDemo(new URLSearchParams(location.search))) return;
  try {
    const url = bridgeUrl();
    const ws = new WebSocket(url);
    const events = [];
    let size = 0;
    const cancel = () => {
      if (prepared?.ws !== ws) return;
      release();
      ws.close();
    };
    const collect = event => {
      size += event.data?.length || 0;
      if (size > 2097152 || events.length >= 256) return cancel();
      events.push(event);
    };
    const timer = setTimeout(cancel, 15000);
    function release() {
      clearTimeout(timer);
      ws.removeEventListener("message", collect);
      ws.removeEventListener("close", cancel);
      window.removeEventListener("pagehide", cancel);
      prepared = null;
    }
    prepared = { ws, url, release, events };
    ws.addEventListener("message", collect);
    ws.addEventListener("close", cancel);
    window.addEventListener("pagehide", cancel);
    performance.mark("tw:bridge-start");
  } catch { /* connect() owns retries and user-facing connection state */ }
}

export function takeBridge(url) {
  if (!prepared) return null;
  const { ws, events, release, url: previous } = prepared;
  release();
  if (url === previous && ws.readyState < WebSocket.CLOSING) return { ws, events };
  ws.close();
  return null;
}
