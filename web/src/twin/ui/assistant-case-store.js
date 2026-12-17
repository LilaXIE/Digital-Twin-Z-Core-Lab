// This is the existing ZB202 diagnostics queue, not a second assistant
// database. An unreadable store must never produce a reassuring zero.
import { caseSummary } from "../../review/cases.js";

// The AI page refreshes on telemetry events. Revalidate the full journal
// only when the browser's stored value changes, including in another tab.
let cache;

export function openCaseCount(storage) {
  let raw;
  try {raw=(storage||globalThis.localStorage).getItem("zb202:cases:1:site");}
  catch {cache=undefined;return null;}
  if(cache&&cache.raw===raw)return cache.count;
  const summary=caseSummary("site",{getItem:()=>raw});
  const count=summary.error?null:summary.open;
  cache={raw,count};
  return count;
}
