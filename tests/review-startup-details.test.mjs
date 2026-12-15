import { test } from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { setLang } from "../web/src/twin/i18n.js";
import { bindStartupDetails, startupDetails } from "../web/src/twin/ui/startup-details.js";

const shell = "tw:shell-interactive", frame = "tw:room-drawn", co2 = "tw:first-live-co2";

function fixture(open = false) {
  const details = new EventTarget(), reads = [], observers = [], entries = [];
  const rows = Object.fromEntries([shell, frame, co2].map(name => [name, {
    textContent: "—",
    toggleAttribute(key, value) { assert.equal(key, "data-ready"); this.ready = value; },
  }]));
  details.open = open;
  details.querySelector = selector => rows[selector.match(/data-mark="(.+?)"/)[1]];
  function toggle() {
    details.open = !details.open;
    details.dispatchEvent(new Event("toggle"));
  }
  const env = {
    performance: {
      getEntriesByName(name, type) {
        reads.push([name, type]);
        return entries.filter(e => e.name === name);
      },
    },
    PerformanceObserver: class {
      constructor(callback) { this.notify = callback; observers.push(this); }
      observe(options) { assert.deepEqual(options, { entryTypes: ["mark"] }); }
      disconnect() { this.disconnected = true; }
    },
  };
  const add = (name, startTime, entryType = "mark") => entries.push({ name, entryType, startTime });
  return { details, rows, toggle, env, reads, observers, add };
}

test("load times start folded and use the current UI language", () => {
  for (const [lang, title, label] of [
    ["zh", "本次加载耗时", "三维模型首帧"],
    ["zh-Hant", "本次載入耗時", "三維模型首幀"],
    ["en", "Page load times", "First 3D frame"],
  ]) {
    setLang(lang);
    assert.ok(startupDetails().includes(title));
    assert.ok(startupDetails().includes(label));
    assert.doesNotMatch(startupDetails(), /<details[^>]+\bopen\b/);
    assert.match(startupDetails(true), /<details[^>]+\bopen\b/);
    assert.equal(startupDetails().match(/data-mark=/g).length, 3);
  }
});

test("only first genuine navigation-relative marks appear, including zero and delayed live data", () => {
  setLang("en");
  const { details, env, rows, reads, observers, toggle, add } = fixture();
  add(shell, 0);
  add(shell, 123);
  add(frame, 100, "measure");
  add(frame, -3);
  add(co2, NaN);
  add("tw:room-visible", 500);
  add("tw:intro-done", 1250);
  const dispose = bindStartupDetails(details, env);
  assert.equal(reads.length, 0);
  assert.equal(observers.length, 0);
  toggle();
  assert.deepEqual(reads, [shell, frame, co2].map(name => [name, "mark"]));
  assert.equal(rows[shell].textContent, "0 ms");
  assert.equal(rows[frame].textContent, "Waiting");
  assert.equal(rows[co2].ready, false);
  add(frame, 2358.7);
  observers[0].notify();
  assert.equal(rows[frame].textContent, "2.36 s");
  assert.equal(rows[co2].textContent, "Waiting");
  add(co2, 4781);
  observers[0].notify();
  assert.equal(rows[co2].textContent, "4.78 s");
  assert.equal(rows[co2].ready, true);
  assert.equal(observers.length, 1);
  assert.equal(observers[0].disconnected, true);
  dispose();
});

test("folding or replacing the menu detaches the observer and ignores already queued callbacks", () => {
  setLang("zh-Hant");
  const { details, env, rows, reads, observers, toggle, add } = fixture(true);
  const dispose = bindStartupDetails(details, env);
  assert.equal(rows[frame].textContent, "等待中");
  toggle();
  assert.equal(observers[0].disconnected, true);
  add(frame, 632.7);
  toggle();
  assert.equal(rows[frame].textContent, "633 ms");
  assert.equal(observers.length, 2);
  dispose();
  const count = reads.length;
  add(co2, 800);
  observers[1].notify();
  toggle();
  toggle();
  assert.equal(observers[1].disconnected, true);
  assert.equal(observers.length, 2);
  assert.equal(reads.length, count);
  assert.equal(rows[co2].textContent, "等待中");
});

test("unsupported timing APIs never generate invented durations", () => {
  setLang("zh");
  const { details, rows, env, add, toggle } = fixture(true);
  bindStartupDetails(details, {})();
  assert.equal(rows[co2].textContent, "不可用");
  const dispose = bindStartupDetails(details, { performance: env.performance });
  assert.equal(rows[co2].textContent, "等待中");
  toggle();
  add(co2, 1060);
  toggle();
  assert.equal(rows[co2].textContent, "1.06 s");
  dispose();
});

// Mount the actual settings menu and event bus without a browser or a renderer.
test("settings redraw keeps disclosure, language, focus and scroll until the menu closes", {
  skip: typeof nodeModule.registerHooks !== "function" && "Requires synchronous Node module hooks",
}, async t => {
  const trigger = new EventTarget();
  const click = () => trigger.dispatchEvent(new Event("click"));
  const menu = {
    hidden: true, renders: 0,
    set innerHTML(value) {
      this.html = value;
      this.renders++;
      this.scrollTop = 0;
      document.activeElement = null;
      this.details = fixture(/<details[^>]+\bopen\b/.test(value)).details;
      this.language = {
        matches: () => false, dataset: { value: "en" },
        hasAttribute: name => name === "data-value",
        closest: () => ({ dataset: { setting: "lang" } }),
        focus(opts) { assert.ok(opts.preventScroll); document.activeElement = this; },
      };
    },
    contains(active) { return active === this.language; },
    querySelectorAll() { return []; },
    querySelector(selector) {
      if (selector === ".tw-startup") return this.details;
      if (selector === '[data-setting="lang"] [data-value="en"]') return this.language;
      return new EventTarget();
    },
  };
  globalThis.document = { getElementById: id => id === "settings-menu" ? menu : trigger };
  globalThis.window = { location: { search: "?lang=zh&demo=0" }, matchMedia: () => new EventTarget() };
  const hooks = nodeModule.registerHooks({
    resolve(id, ctx, next) {
      const js = code => ({ shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(code) });
      if (id.endsWith(".css")) return js("");
      if (id === "./workspace.js") return js("export const profileSettings=()=>''");
      if (id === "../scene/quality.js") return js("export const currentTier=null,applyTier=null,TIERS={}");
      if (id === "./internal.js") return js("export const startCoordinatePick=null");
      if (id === "./export.js") return js("export const printWeeklyReport=null,shareUrl=null,showQr=null");
      if (id === "./dom.js") return js(`let close;
        export const escapeHtml=String, closePopover=()=>close();
        export function openAsPopover(menu,button,{onClose}) {
          menu.hidden=false;
          close=()=>{menu.hidden=true;onClose()};
        }`);
      return next(id, ctx);
    },
  });
  t.after(() => { hooks.deregister(); delete globalThis.window; delete globalThis.document; });
  const { initSettings } = await import("../web/src/twin/ui/settings.js");
  const { updateSetting, on, emit } = await import("../web/src/twin/state.js");
  setLang("zh");
  on("setting:lang", setLang);
  initSettings();
  click();
  assert.match(menu.html, /本次加载耗时/);
  menu.details.open = true;
  menu.scrollTop = 118;
  document.activeElement = menu.language;
  updateSetting("lang", "en");
  assert.match(menu.html, /Page load times/);
  assert.equal(menu.details.open, true);
  assert.equal(document.activeElement, menu.language);
  assert.equal(menu.scrollTop, 118);
  emit("data", { kind: "telemetry" });
  assert.equal(menu.renders, 2);
  emit("data", { kind: "dataset" });
  assert.equal(menu.renders, 3);
  assert.equal(menu.scrollTop, 118);
  click();
  updateSetting("theme", "dark");
  assert.equal(menu.renders, 3);
  click();
  assert.equal(menu.details.open, false);
  click();
});
