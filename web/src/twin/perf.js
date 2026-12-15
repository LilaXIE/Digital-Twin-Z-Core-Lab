// Start-up timing: performance marks from opening the page to the room on screen. With
// ?mode=internal prints a table. ?timing=1 emits a compact snapshot at each startup
// milestone for cold/repeat testing. Nothing here transmits timings or resource URLs.
const PREFIX = "tw:";

function timingSnapshot() {
  const at = {};
  for (const entry of performance.getEntriesByType("mark")) {
    if (entry.name.startsWith(PREFIX)) at[entry.name.slice(PREFIX.length)] ??= Math.round(entry.startTime);
  }
  const navigation = performance.getEntriesByType("navigation")[0];
  const room = performance.getEntriesByType("resource").find(item => /\/zb202\.bim(\?|$)/.test(item.name));
  console.info("ZB202 timing " + JSON.stringify({
    navigationResponseMs: Math.round(navigation?.responseStart || 0),
    firstContentMs: Math.round(performance.getEntriesByName("first-contentful-paint")[0]?.startTime || 0),
    roomTransferBytes: room?.transferSize, roomRequestMs: Math.round(room?.duration || 0), at
  }));
}

export function mark(name) {
  try {
    performance.mark(PREFIX + name);
    if ((name === "intro-done" || name === "first-live-co2" || name === "room-drawn")
        && new URLSearchParams(location.search).get("timing") === "1") timingSnapshot();
  } catch { /* marks are optional */ }
}

export function reportTimings(print) {
  if (!print) return;
  const marks = performance.getEntriesByType("mark").filter((entry) => entry.name.startsWith(PREFIX));
  let previous = 0;
  console.table(marks.map((entry) => {
    const row = { step: entry.name.slice(PREFIX.length), "ms since navigation": Math.round(entry.startTime), "ms since previous": Math.round(entry.startTime - previous) };
    previous = entry.startTime;
    return row;
  }));
}
