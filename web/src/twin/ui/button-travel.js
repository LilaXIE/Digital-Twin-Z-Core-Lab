// Let even a very short tap reach the end of its stroke. Only the visual
// release waits. The action, focus, drag and scroll all stay native.
export function bindButtonTravel(root, win, reduce) {
  const held = new Map();
  const start = (event, id) => {
    if (reduce()) return;
    const button = event.target.closest?.(
      "button:enabled, .tw-views a, .tw-capsule, .tw-stat, .tw-ai-card," +
      ":is(#theme-panel,#sensor-sheet,.dg-dialog) summary, #theme-panel tr[data-device], .dg-tabs label"
    );
    if (!button) return;
    const bar = button.closest(".tw-tabbar,.tw-segmented");
    held.set(id, { button, bar, start:win.performance.now() });
    button.dataset.depressed = "";
    button.classList.add("is-pressed");
    bar?.classList.add("is-pressing");
  };
  const finish = (id, cancel = false) => {
    const stroke = held.get(id);
    if (!stroke) return;
    const release = () => {
      if (held.get(id) !== stroke) return;
      held.delete(id);
      const {button, bar} = stroke;
      if (![...held.values()].some(s => s.button === button)) {
        delete button.dataset.depressed;
        button.classList.remove("is-pressed");
      }
      if (bar && ![...held.values()].some(s => s.bar === bar)) bar.classList.remove("is-pressing");
    };
    const delay = 145 - (win.performance.now() - stroke.start);
    if (cancel || delay <= 0) release();
    else win.setTimeout(release, delay);
  };
  const begin = (event, id) => { finish(id, true); start(event, id); };
  root.addEventListener("pointerdown", e => { if (e.button === 0) begin(e, e.pointerId); }, true);
  root.addEventListener("pointerup", e => finish(e.pointerId), true);
  root.addEventListener("pointercancel", e => finish(e.pointerId, true), true);
  root.addEventListener("keydown", e => {
    if (!e.repeat && (e.key === " " || e.key === "Enter")) begin(e, e.key);
  }, true);
  root.addEventListener("keyup", e => finish(e.key), true);
  win.addEventListener("blur", () => { for (const id of held.keys()) finish(id, true); });
}
