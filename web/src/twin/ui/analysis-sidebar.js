// Keep a single set of actions as the AI surface moves between the BIM drawer
// and fullscreen. On narrow surfaces it floats over, never squeezes, the plots.
export function bindAnalysisSidebar(surface, redraw) {
  const inner = surface.querySelector(".tw-ai-inner");
  const header = inner.querySelector(".tw-ai-top");
  const toggle = header.querySelector('[data-action="sidebar"]');
  const sidebar = inner.querySelector(".tw-ai-sidebar");
  const dismiss = inner.querySelector(".tw-ai-dismiss");
  const grid = inner.querySelector(".tw-analysis-grid");
  const status = sidebar.querySelector("[data-rd-status]");
  const empty = sidebar.querySelector("[data-rd-empty]");
  const messages = status.parentElement;
  let compact, floating = false, pinned = true, plotWidth = 0;

  function sync() {
    const open = compact ? floating : pinned;
    sidebar.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    dismiss.hidden = !(compact && open);
    grid.inert = !dismiss.hidden;
    // A missing forecast or an unavailable calibration must still be visible
    // when the drawer is closed. Never duplicate live regions.
    if (open && !messages.contains(status)) messages.append(status, empty);
    if (!open && !grid.contains(status)) grid.prepend(status, empty);
  }
  function measure(width) {
    if (!width || compact === (width < 900)) return;
    compact = width < 900;
    floating = false;
    inner.classList.toggle("nav-compact", compact);
    sync();
  }
  function closeDrawer() {
    floating = false;
    sync();
    toggle.focus({preventScroll:true});
  }
  toggle.addEventListener("click", () => {
    if (compact) floating = !floating;
    else pinned = !pinned;
    sync();
    if (floating) sidebar.querySelector("button").focus({preventScroll:true});
  });
  dismiss.addEventListener("click", closeDrawer);
  inner.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !floating) return;
    event.stopPropagation();
    event.preventDefault();
    closeDrawer();
  });
  // Release the scrollport before an action targets it or opens a dialog.
  sidebar.addEventListener("click", event => {
    if (floating && event.target.closest("button:enabled")) closeDrawer();
  }, true);
  header.addEventListener("click", event => {
    if (floating && !toggle.contains(event.target)) closeDrawer();
  }, true);

  measure(surface.clientWidth);
  const observer = new ResizeObserver(entries => {
    for (const entry of entries) {
      if (entry.target === surface) measure(entry.contentRect.width);
      if (entry.target === header) {
        const h = entry.borderBoxSize?.[0]?.blockSize ?? header.offsetHeight;
        if (h > 0) surface.style.setProperty("--toolbar-height", h + "px");
      }
      if (entry.target === grid && entry.contentRect.width > 0) {
        const width = entry.contentRect.width;
        if (plotWidth && width !== plotWidth) redraw();
        plotWidth = width;
      }
    }
  });
  for (const node of [surface, header, grid]) observer.observe(node);
  return observer;
}
