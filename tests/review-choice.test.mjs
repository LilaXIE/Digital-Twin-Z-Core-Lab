import test from "node:test";
import assert from "node:assert/strict";
import { choicePosition } from "../web/src/twin/ui/choice.js";

const viewport = { width: 390, height: 640, offsetLeft: 0, offsetTop: 0 };
const menu = { width: 168, height: 243 };
const anchor = (x, y) => ({ left: x, right: x + 100, top: y, bottom: y + 42 });

test("the fallback picker hugs its trigger, flips at the viewport edge and avoids clipping", () => {
  assert.deepEqual(choicePosition(anchor(33, 120), menu, viewport), { left: 33, top: 167, height: 243 });
  assert.deepEqual(choicePosition(anchor(270, 535), menu, viewport), { left: 212, top: 287, height: 243 });
  assert.equal(choicePosition(anchor(200, -60), menu, viewport), null);
  const reduced = { width: 300, height: 230, offsetTop: 30, offsetLeft: 60 };
  assert.deepEqual(choicePosition(anchor(60, 110), menu, reduced), { left: 70, top: 157, height: 93 });
});

test("the fallback skips disabled rows, preserves Escape, and commits one bubbling change on Enter", async t => {
  const listeners = {};
  const body = { append(node) { this.menu = node; } };
  class Element extends EventTarget {
    constructor() {
      super();
      Object.assign(this, { style: {}, dataset: {}, rows: [], isConnected: true });
    }
    setAttribute(name, value) { this[name] = value; }
    removeAttribute(name) { if (name === "data-current") delete this.dataset.current; }
    getBoundingClientRect() { return menu; }
    querySelector() { return this.rows.find(r => Object.hasOwn(r.dataset, "current")); }
    append(row) { this.rows.push(row); }
    showPopover() {}
    scrollIntoView() {}
    focus() { this.focused = true; }
    remove() { this.isConnected = false; }
  }
  const env = {
    HTMLElement: Element,
    document: {
      body, createElement: () => new Element(),
      addEventListener(type, fn) { listeners[type] = fn; },
    },
    window: { visualViewport: Object.assign(new EventTarget(), viewport) },
    ResizeObserver: class { observe() {} disconnect() {} },
    CSS: { supports: () => false },
  };
  for (const [name, value] of Object.entries(env)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => { if (before) Object.defineProperty(globalThis, name, before); else delete globalThis[name]; });
  }
  await import("../web/src/twin/ui/choice.js?fallback");
  const select = Object.assign(new Element(), {
    matches: () => true, closest: () => null, getAttribute: () => "People",
    getBoundingClientRect: () => anchor(45, 230), clientWidth: 100, selectedIndex: 0,
    options: [1, 2, 3].map((label, index) => ({
      label, index, selected: !index, matches: () => index === 1, closest: () => select,
    })),
  });
  const events = [];
  for (const type of ["input", "change"]) select.addEventListener(type, event => events.push([type, event.bubbles]));
  const open = () => listeners.click({ target: select, button: 0, preventDefault() {}, stopPropagation() {} });
  const key = key => body.menu.dispatchEvent(Object.assign(new Event("keydown"), { key }));
  open();
  key("ArrowDown");
  assert.equal(body.menu["aria-activedescendant"], "tw-choice-2");
  key("Escape");
  assert.equal(select.selectedIndex, 0);
  assert.equal(body.menu.isConnected, false);
  assert.ok(select.focused);
  open();
  key("ArrowDown");
  key("Enter");
  assert.equal(select.selectedIndex, 2);
  assert.deepEqual(events, [["input", true], ["change", true]]);
  assert.equal(select.dataset.choiceOpen, undefined);
});
