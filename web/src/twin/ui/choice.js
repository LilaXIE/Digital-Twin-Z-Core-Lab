// CSS handles modern pickers. On browsers with Popover but no base-select,
// enhance on demand: the original select remains the sole form control.
const selector = ":is(#ai-page,.mc-root,#theme-panel,#sensor-sheet,.dg-dialog) select:enabled:not([multiple]):not([size])";
const activation = [" ", "Enter", "ArrowDown", "ArrowUp"];

export function choicePosition(anchor, menu, viewport) {
  const edge = 10, gap = 5;
  const x = viewport.offsetLeft + edge, y = viewport.offsetTop + edge;
  const right = viewport.offsetLeft + viewport.width - edge;
  const bottom = viewport.offsetTop + viewport.height - edge;
  if (anchor.bottom <= y || anchor.top >= bottom || anchor.right <= x || anchor.left >= right) return null;
  const above = anchor.top - gap - y, below = bottom - anchor.bottom - gap;
  const flip = below < menu.height && above > below;
  const height = Math.max(0, Math.min(flip ? above : below, menu.height));
  return {
    left: Math.max(x, Math.min(anchor.left, right - menu.width)),
    top: flip ? anchor.top - gap - height : anchor.bottom + gap,
    height,
  };
}

let current;
function openChoice(select) {
  if (current?.select === select) return current.close();
  current?.close(false);
  const options = Array.from(select.options);
  const enabled = options.filter(item => !item.hidden && !item.matches(":disabled"));
  if (!enabled.length) return;
  const dialog = select.closest("dialog");
  const menu = document.createElement("div");
  menu.className = "tw-choices";
  menu.popover = "manual";
  menu.tabIndex = -1;
  menu.setAttribute("role", "listbox");
  const label = select.getAttribute("aria-label") || select.labels?.[0]?.firstChild?.textContent?.trim();
  if (label) menu.setAttribute("aria-label", label);
  const rows = options.map((option, i) => {
    const row = document.createElement("div");
    row.id = "tw-choice-" + i;
    row.textContent = option.label;
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", String(option.selected));
    if (option.matches(":disabled")) row.setAttribute("aria-disabled", "true");
    row.hidden = option.hidden;
    menu.append(row);
    return row;
  });
  (dialog || document.body).append(menu);
  const controller = new AbortController();
  const listen = (target, type, fn) => target.addEventListener(type, fn, { capture: true, signal: controller.signal });
  let index = Math.max(0, enabled.indexOf(options[select.selectedIndex]));
  const resize = new ResizeObserver(place);
  function close(restore = true) {
    if (controller.signal.aborted) return;
    controller.abort();
    resize.disconnect();
    current = null;
    menu.remove();
    delete select.dataset.choiceOpen;
    if (restore && select.isConnected) select.focus({ preventScroll: true });
  }
  function place() {
    if (controller.signal.aborted) return;
    if (!select.isConnected || !select.clientWidth || select.disabled) return close(false);
    const rect = select.getBoundingClientRect();
    const viewport = window.visualViewport;
    menu.style.minWidth = Math.min(rect.width, viewport.width - 20) + "px";
    menu.style.maxHeight = "";
    const pos = choicePosition(rect, menu.getBoundingClientRect(), viewport);
    if (!pos?.height) return close(false);
    menu.style.left = pos.left + "px";
    menu.style.top = pos.top + "px";
    menu.style.maxHeight = pos.height + "px";
  }
  function highlight(i) {
    menu.querySelector("[data-current]")?.removeAttribute("data-current");
    index = Math.max(0, Math.min(enabled.length - 1, i));
    const row = rows[enabled[index].index];
    row.dataset.current = "";
    menu.setAttribute("aria-activedescendant", row.id);
    row.scrollIntoView({ block: "nearest" });
  }
  function choose(option) {
    close();
    if (!select.isConnected || select.disabled || !enabled.includes(option) || option.selected ||
        option.matches(":disabled") || option.closest("select") !== select) return;
    select.selectedIndex = option.index;
    select.dispatchEvent(new Event("input", { bubbles: true }));
    select.dispatchEvent(new Event("change", { bubbles: true }));
  }
  current = { select, close };
  select.dataset.choiceOpen = "";
  menu.showPopover();
  place();
  if (!menu.isConnected) return;
  menu.focus({ preventScroll: true });
  highlight(index);
  resize.observe(select);
  listen(document, "scroll", e => { if (!menu.contains(e.target)) place(); });
  listen(window.visualViewport, "resize", place);
  listen(window.visualViewport, "scroll", place);
  listen(document, "pointerdown", e => { if (!menu.contains(e.target) && e.target !== select) close(false); });
  if (dialog) listen(dialog, "close", () => close(false));
  listen(menu, "mousedown", e => { if (e.target !== menu) e.preventDefault(); });
  listen(menu, "click", e => {
    const option = options[rows.indexOf(e.target)];
    if (enabled.includes(option)) choose(option);
  });
  listen(menu, "keydown", e => {
    if (e.key === "Tab") return close();
    if (e.key !== "Escape" && !activation.includes(e.key) && !["Home", "End"].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Escape") close();
    else if (e.key === "Enter" || e.key === " ") choose(enabled[index]);
    else if (e.key === "Home" || e.key === "End") highlight(e.key === "Home" ? 0 : enabled.length - 1);
    else highlight(index + (e.key === "ArrowDown" ? 1 : -1));
  });
}

if (typeof HTMLElement !== "undefined" && "showPopover" in HTMLElement.prototype && window.visualViewport &&
    !CSS.supports("(appearance:base-select) and selector(select::picker(select))")) {
  // Delegation survives the planner's re-render. Older browsers without
  // top-layer positioning retain the native keyboard and touch picker.
  for (const type of ["mousedown", "click", "keydown"]) {
    document.addEventListener(type, event => {
      if (!event.target.matches?.(selector) || event.defaultPrevented ||
          (type === "keydown" ? !activation.includes(event.key) : event.button !== 0)) return;
      event.preventDefault();
      event.stopPropagation();
      if (type !== "mousedown") openChoice(event.target);
    }, true);
  }
}
