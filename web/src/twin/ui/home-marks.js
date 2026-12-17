// Pair the status with its subject even when tint is unavailable. The check
// belongs to the alarm queue or the CO₂ reading, never the entire room.
const breeze = '<path d="M3 8h8a2.5 2.5 0 1 0-2.5-2.5M2 12h16a3.25 3.25 0 1 0-3.25-3.25M4 16h4.5a2.5 2.5 0 1 1-2.5 2.5"/>';
const marks = {
  clear: '<path d="M13 17H4.7a1 1 0 0 1-.83-1.55C5 13.73 5.5 12.4 5.5 9.5a6.5 6.5 0 1 1 13 0v1.4M9.25 20a3.2 3.2 0 0 0 4 1.17M15 15.6l2.25 2.25L22 13"/>',
  excellent: breeze+'<path d="m14 18 2.5 2.5L22 15"/>',
  good: breeze+'<path d="M17.5 15.25v2.25m0 3v.1"/>',
  below: breeze+'<path d="M17.75 21v-6m-3 3 3-3 3 3"/>',
  stale: '<path d="M4.2 7.5a9 9 0 1 1 .1 9.25M4 3.5v4.25h4.25M12 7v5l3.5 2"/><path d="M3.1 11.75v.5"/>',
};
export function statusMark(type) {
  return `<svg class="tw-summary-mark" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor"
    stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${marks[type]}</svg>`;
}
