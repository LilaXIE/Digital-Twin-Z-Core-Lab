import { prepareBridge } from "./data/handshake.js";

prepareBridge();
void import("./app.js").then(app => app.startup).then(
  () => window.dispatchEvent(new Event("tw:boot-ready")),
  error => {
    console.error("ZB202 startup failed", error);
    window.dispatchEvent(new Event("tw:boot-failed"));
  },
);
