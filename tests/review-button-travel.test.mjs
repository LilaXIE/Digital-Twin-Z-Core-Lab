import assert from "node:assert/strict";
import test from "node:test";
import { bindButtonTravel } from "../web/src/twin/ui/button-travel.js";

function controls() {
  const handlers = new Map(), timers = [];
  let time = 0, reduce = false;
  const win = {
    addEventListener: (name, fn) => handlers.set(name, fn),
    performance: { now: () => time },
    setTimeout: (fn, delay) => timers.push({ fn, due: time + delay }),
  };
  bindButtonTravel(win, win, () => reduce);
  const key = {
    dataset: {}, classList: { add() {}, remove() {} },
    closest: selector => selector.includes("button:enabled") ? key : null,
  };
  const emit = (name, data = {}) => handlers.get(name)({ target:key, pointerId:1, button:0, ...data });
  const tick = elapsed => {
    time += elapsed;
    while (timers.length && timers[0].due <= time) timers.shift().fn();
  };
  return { emit, tick, down: () => "depressed" in key.dataset, reduce: () => { reduce = true; } };
}

test("a quick tap completes its travel and a previous release cannot interrupt a second press", () => {
  const { emit, tick, down } = controls();
  emit("pointerdown");
  tick(20);
  emit("pointerup");
  tick(45);
  assert.equal(down(), true);
  emit("pointerdown");
  tick(100);
  assert.equal(down(), true);
  emit("pointerup");
  tick(60);
  assert.equal(down(), false);
});

test("cancel, blur, simultaneous presses, keyboard and reduced motion leave no stuck state", () => {
  const { emit, tick, down, reduce } = controls();
  emit("pointerdown");
  emit("keydown", { key: " " });
  emit("pointercancel");
  assert.equal(down(), true);
  tick(250);
  emit("keyup", { key: " " });
  assert.equal(down(), false);
  emit("pointerdown");
  emit("blur");
  assert.equal(down(), false);
  reduce();
  emit("pointerdown");
  assert.equal(down(), false);
});
