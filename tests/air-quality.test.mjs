import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { SITE, thresholds } from "../web/src/twin/config/site.js";
import { ingestTelemetry, createDataset } from "../web/src/twin/data/devices.js";
import { roomState } from "../web/src/twin/ui/room-state.js";
import { setLang, t } from "../web/src/twin/i18n.js";

// The browser state module reads these two settings on first import.
globalThis.window = { location: { search: "?lang=zh" }, matchMedia: () => ({ addEventListener() {} }) };
const { live, setAlarmState } = await import("../web/src/twin/data/store.js");
const { alarms, ALARM_TITLE, todaySummary, roomMetric, metricStatus } = await import("../web/src/twin/data/derived.js");
const { todayHtml } = await import("../web/src/twin/ui/today.js");
const { ui } = await import("../web/src/twin/state.js");
const particle = "AM308-01";
const read = (values, at = Date.now()) => ingestTelemetry(live, { deviceId: particle, values, receivedAt: new Date(at).toISOString() });

beforeEach(() => {
  Object.assign(live, createDataset("live"), { acknowledgedParticleAlarm: null });
  live.connection = { known: true, connected: true };
  ui.replay = null;
  setLang("zh");
});

test("PM2.5 warning and detail agree even when CO₂ is low, in all three languages", () => {
  read({ co2: 470, pm25: 394, pm10: 395 });
  const [issue] = alarms();
  assert.equal(issue.type, "pm25-high");
  assert.equal(issue.deviceId, particle);
  assert.equal(metricStatus("pm25", roomMetric("pm25").value).level, "poor");
  for (const lang of ["zh", "zh-Hant", "en"]) {
    setLang(lang);
    assert.match(t(ALARM_TITLE[issue.type]), /PM2\.5/);
    assert.match(t(issue.detailKey, issue.detailVars), /394 > 35 µg\/m³/);
    assert.doesNotMatch(t("allClear"), /一切正常|All clear/);
  }
  ui.replay = { room: { pm25: 10 } };
  assert.equal(alarms()[0].type, "pm25-high"); // playback cannot dismiss a live alarm
});

test("a PM acknowledgement expires on recovery and the next incident reopens", () => {
  const limit = thresholds.pm25.poorAbove;
  read({ pm25: limit + 1 });
  setAlarmState(alarms()[0].id, "acknowledged");
  assert.equal(alarms()[0].state, "acknowledged");
  read({ pm25: limit });
  assert.equal(alarms().length, 0);
  read({ pm25: limit + 1 });
  assert.equal(alarms()[0].state, "active");
});

test("missing, invalid and stale PM2.5 values do not produce an all-clear or a current threshold breach", () => {
  assert.equal(alarms()[0].type, "pm25-missing");
  read({ pm25: 394 }, Date.now() - SITE.staleAfterMs - 5000);
  read({ co2: 450 });
  assert.equal(alarms()[0].type, "pm25-stale");
  assert.equal(roomMetric("pm25").stale, true);
  read({ pm25: -1 });
  assert.equal(roomMetric("pm25").value, null);
  assert.equal(alarms()[0].type, "pm25-missing");
  read({ pm25: 3 }, Date.now() + 600000);
  assert.equal(alarms()[0].type, "pm25-missing");
  live.connection.connected = false;
  assert.deepEqual(alarms().map(a => a.type), ["connection"]);
});

test("untrusted CO₂ is never promoted to a good room reading just because the room is occupied", () => {
  read({ co2: 420 });
  live.sensorHealth = { sensors: { [particle]: { state: "suspect" } } };
  const result = roomMetric("co2");
  assert.equal(result.value, null);
  assert.equal(result.excluded, 1);
  assert.equal(roomState({ working: true, occupancy: { count: 2 }, co2: result.value }).key, "co2Missing");
});

test("CO₂ history needs the full window and even a complete window yields a single-metric label", () => {
  const now = Date.parse("2026-12-14T08:00:00Z");
  const co2 = Array.from({ length: 48 }, (_, i) => [now - (47 - i) * 600000, 475]);
  live.roomHistory = { stepMinutes: 10, sensors: { [particle]: { co2 } } };
  const full = todaySummary(now);
  assert.equal(full.average8h, 475);
  for (const lang of ["zh", "zh-Hant", "en"]) {
    setLang(lang);
    const text = todayHtml(full);
    assert.ok(text.includes(t("iaqExcellent")));
    assert.match(text, /CO₂ (单项|單項|only)/);
    assert.doesNotMatch(text, /卓越|Excellent Class|Certification|认证|認證/);
  }
  co2[11][1] = null;
  const partial = todaySummary(now);
  assert.equal(partial.average8h, null);
  assert.equal(partial.iaqClass, null);
  assert.ok(todayHtml(partial).includes(t("co2Partial")));
});
