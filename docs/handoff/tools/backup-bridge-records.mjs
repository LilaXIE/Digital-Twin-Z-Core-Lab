// Saves what the ZB202 bridge keeps only on its own disk, before the bridge is redeployed:
// comfort votes, the meeting calendar, notes and the audit log. Needs Node 22 or later, no packages.
//
//   node backup-bridge-records.mjs [output folder]
//
// Environment:
//   ZB202_BRIDGE_URL   bridge address (default wss://zb202-bridge.onrender.com)
//   ZB202_MEMBER_KEY   a member access key. Without it only what visitors see is saved: the comfort
//                      votes of the past 48 hours and the calendar without meeting titles.
//
// The script sends nothing that changes the room or the records, with one exception: signing in
// with a member key adds one "login" line to the audit log, as any sign-in does.
// What the bridge hands out is limited: the audit log to its latest 50 entries and comfort votes to
// the past 48 hours. Older entries exist only in files on the Render disk.
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const url = process.env.ZB202_BRIDGE_URL || "wss://zb202-bridge.onrender.com";
const key = process.env.ZB202_MEMBER_KEY || "";
const outDir = process.argv[2] || path.join(os.homedir(), "Documents", "zb202-bridge-backups");
const SETTLE_MS = 6000;
const CONNECT_TIMEOUT_MS = 90000; // a sleeping Render service takes a while to wake

const kept = new Set(["feedback", "calendar", "notes", "audit-log", "control-status", "control-mode", "bridge-status"]);
const latest = {};
let member = null;
let loginError = null;

const socket = new WebSocket(url);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const opened = new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`No connection to ${url} within ${CONNECT_TIMEOUT_MS / 1000} s`)), CONNECT_TIMEOUT_MS);
  socket.addEventListener("open", () => { clearTimeout(timer); resolve(); });
  socket.addEventListener("error", () => { clearTimeout(timer); reject(new Error(`Connection to ${url} failed`)); });
});
let sessionReply = () => {};
socket.addEventListener("message", (event) => {
  let message;
  try { message = JSON.parse(String(event.data)); } catch { return; }
  if (message.type === "session") {
    member = message.member || null;
    loginError = message.error || null;
    sessionReply();
    return;
  }
  if (kept.has(message.type)) latest[message.type] = message;
});

try {
  await opened;
  await sleep(SETTLE_MS);
  const visitor = { feedback: latest.feedback?.entries ?? null, calendar: latest.calendar?.meetings ?? null };
  if (key) {
    const replied = new Promise((resolve) => { sessionReply = resolve; });
    socket.send(JSON.stringify({ type: "login", requestId: `backup-${Date.now().toString(36)}`, key }));
    await Promise.race([replied, sleep(15000)]);
    if (member) await sleep(SETTLE_MS);
  }

  const status = latest["control-status"] || {};
  const membersOnly = Boolean(status.writeProtected);
  const full = Boolean(member) || !membersOnly;
  const record = {
    savedAt: new Date().toISOString(),
    bridge: url,
    signedInAs: member,
    complete: full,
    limits: { auditLog: "latest 50 entries", comfortVotes: "past 48 hours" },
    controlMode: latest["control-mode"]?.mode ?? null,
    comfortVotes: latest.feedback?.entries ?? visitor.feedback,
    calendar: { withTitles: full, meetings: latest.calendar?.meetings ?? visitor.calendar },
    notes: full ? latest.notes?.notes ?? null : null,
    auditLog: full ? latest["audit-log"]?.entries ?? null : null,
  };

  await mkdir(outDir, { recursive: true });
  const stamp = record.savedAt.replace(/[:.]/g, "-");
  const file = path.join(outDir, `zb202-bridge-records-${stamp}.json`);
  await writeFile(file, `${JSON.stringify(record, null, 1)}\n`);

  const count = (list) => (Array.isArray(list) ? String(list.length) : "not available");
  console.log(`Saved ${file}`);
  console.log(`  comfort votes (past 48 h): ${count(record.comfortVotes)}`);
  console.log(`  calendar meetings: ${count(record.calendar.meetings)}${record.calendar.withTitles ? "" : " (without titles)"}`);
  console.log(`  notes: ${count(record.notes)}`);
  console.log(`  audit log (latest 50): ${count(record.auditLog)}`);
  if (key && !member) console.log(`  Sign-in failed (${loginError || "no reply"}); only the visitor part was saved.`);
  if (!key && membersOnly) console.log("  No member key given: notes, the audit log and meeting titles were not saved.");
  process.exitCode = key && !member ? 2 : 0;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  socket.close();
}
