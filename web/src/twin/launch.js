import { prepareBridge } from "./data/handshake.js";

prepareBridge();
import("./app.js").catch(error => {
  console.error("ZB202 startup failed", error);
  document.querySelector("#intro-error").hidden = false;
  document.querySelector("#intro-text").textContent = "ZB202";
  document.querySelector("#reload-btn").onclick = () => location.reload();
});
