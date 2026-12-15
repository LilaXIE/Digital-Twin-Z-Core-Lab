import test from "node:test";
import assert from "node:assert/strict";
import { analyzeCSV } from "../web/src/review/engine.js";

test("reads ZB202 room exports in all three languages, ignoring individual sensor columns", () => {
  for (const [time, temp, rh] of [
    ["时间（香港）", "温度", "湿度"],
    ["時間（香港）", "溫度", "濕度"],
    ["Time (Hong Kong)", "Temperature", "Humidity"],
  ]) {
    const csv = [
      `\ufeff${time},CO₂ (ppm),${temp} (°C),${rh} (%),AM103-08 CO₂ (ppm)`,
      "2026-12-14 08:10,580,23.1,60,720",
      "2026-12-14 08:00,500,25.1,62,675",
      "",
    ].join("\r\n");
    const r = analyzeCSV(csv);
    assert.deepEqual(r.columns, ["co2", "temp", "rh"]);
    assert.equal(r.stepMinutes, 10);
    assert.equal(r.start, Date.UTC(2026, 11, 14, 8));
    assert.equal(r.end, Date.UTC(2026, 11, 14, 8, 10));
    assert.deepEqual(r.stats.co2, { min: 500, max: 580, mean: 540, count: 2, coverage: 1 });
    assert.deepEqual(r.stats.watts, { min: null, max: null, mean: null, count: 0, coverage: 0 });
    assert.equal(r.invalidRows, 0);
    assert.equal(r.kWh, null);
    assert.equal(r.offKWh, null);
    assert.equal(r.offCost, null);
    assert.equal(r.offAhuHours, null);
  }
});

test("handles quoted comma, escaped quotes, embedded newline, units and valid zeros", () => {
  const r = analyzeCSV(`timestamp,"CO2 [ppm]",PM2.5 (µg/m³),temp_c,rh,people,plug_power_kw,ahu_status,notes
2026-12-14T19:00:00,"1,023",394,26.1,55,0,1.25,ON,"a, ""b""
continued"
2026-12-14T20:00:00,450,0,26,55,2,0,停机,""`, { tariff: 2 });
  assert.equal(r.rows.length, 2);
  assert.equal(r.rows[0].watts, 1250);
  assert.equal(r.rows[0].co2, 1023);
  assert.equal(r.rows[1].pm25, 0);
  assert.equal(r.rows[1].ahu, 0);
  assert.equal(r.invalidCells, 0);
  assert.equal(r.kWh, 1.25);
  assert.equal(r.offKWh, 1.25);
  assert.equal(r.offAhuHours, 1);
  assert.equal(r.offCost, 2.5);
});

test("counts missing slots, omits gaps and does not project the final value", () => {
  const r = analyzeCSV(`timestamp,watts,ahu,people
2026-12-14 18:00,250,0,1
2026-12-14 18:15,9000,1,1
2026-12-14 19:00,,1,1
2026-12-14 19:15,10000,1,1`);
  assert.equal(r.missing, 2);
  assert.equal(r.gaps, 1);
  assert.equal(r.coverage, 4 / 6);
  assert.equal(r.stats.watts.coverage, 3 / 6);
  assert.equal(r.invalidCells, 1);
  assert.equal(r.rows[2].watts, null);
  assert.deepEqual(r.rows.map(p => p.hours), [0.25, 0, 0.25, 0]);
  assert.equal(r.includedHours, 0.5);
  assert.equal(r.powerHours, 0.25);
  assert.equal(r.offPowerHours, 0.25);
  assert.equal(r.offHours, 0.5);
  assert.equal(r.offAhuHours, 0.25);
  assert.equal(r.kWh, 0.0625);
  assert.equal(r.offCost, 0.09375);
});

test("splits energy at working-hour boundaries, independent of browser timezone", () => {
  const r = analyzeCSV(`timestamp,watts
2026/12/14 7:30,1000
2026/12/14 8:30,1000
2026/12/14 9:30,9999`, { startHour: 8, endHour: 9 });
  assert.deepEqual(r.rows.map(p => p.off), [true, false, true]);
  assert.deepEqual(r.rows.map(p => p.offHours), [0.5, 0.5, 0]);
  assert.equal(r.kWh, 2);
  assert.equal(r.offKWh, 1);
  assert.equal(r.offCost, 1.5);
});

test("weekend and overnight boundaries follow the shift start date", () => {
  const csv = `timestamp,watts,ahu
2026-12-11 21:00,1000,1
2026-12-12 03:00,1000,1
2026-12-12 09:00,1000,0`;
  const nights = analyzeCSV(csv, { startHour: 22, endHour: 6 });
  assert.deepEqual(nights.rows.map(p => p.off), [true, false, true]);
  assert.equal(nights.offKWh, 4);
  assert.equal(nights.offAhuHours, 4);
  assert.equal(analyzeCSV(csv).offKWh, 12);
  assert.equal(analyzeCSV(csv, { weekdaysOnly: false }).offKWh, 11);
  assert.equal(analyzeCSV(csv, { startHour: 0, endHour: 24, weekdaysOnly: false }).offKWh, null);
});

test("one week of ten-minute sampling has exactly 168 hours and 50 weekday working hours", () => {
  const source = ["timestamp,watts,ahu"];
  for (let i = 0; i <= 7 * 144; i++) {
    const t = new Date(Date.UTC(2026, 11, 7, 0, i * 10)).toISOString().slice(0, 16);
    source.push(`${t},1000,1`);
  }
  const r = analyzeCSV(source.join("\n"));
  assert.equal(r.includedHours, 168);
  assert.equal(r.powerHours, 168);
  assert.equal(r.offHours, 118);
  assert.equal(r.offKWh, 118);
  assert.equal(r.offAhuHours, 118);
  assert.equal(r.offCost, 177);
});

test("zero usage and unknown off-hours usage are distinct", () => {
  const csv = `timestamp,watts,ahu
2026-12-14 18:00,0,0
2026-12-14 19:00,100,1`;
  const zeros = analyzeCSV(csv);
  assert.equal(zeros.offCost, 0);
  assert.equal(zeros.offAhuHours, 0);
  const unknown = analyzeCSV(csv.replace(",0,0", ",,"));
  assert.equal(unknown.offCost, null);
  assert.equal(unknown.offAhuHours, null);
  assert.equal(unknown.offPowerHours, 0);
});

test("duplicates never double count and conflicting measurements remain unknown", () => {
  const r = analyzeCSV(`timestamp,co2,pm25,watts
2026-12-14 18:00,600,,100
2026-12-14 18:00,650,11,100
2026-12-14 18:00,650,11,100
2026-12-14 19:00,500,10,200`);
  assert.equal(r.rows.length, 2);
  assert.equal(r.duplicates, 2);
  assert.equal(r.rows[0].co2, null);
  assert.equal(r.rows[0].pm25, 11);
  assert.equal(r.invalidCells, 2);
  assert.equal(r.stats.co2.count, 1);
  assert.equal(r.kWh, 0.1);
});

test("bad dates, shifted columns and impossible values do not pollute readings", () => {
  const r = analyzeCSV(`timestamp,co2,pm25,temp,rh,people,watts,ahu
2026-02-29 07:30,500,0,22,50,0,10,0
2026-02-28 08:00,0,-1,1e999,101,3.5,-10,2
2026-02-28 08:15,600,20,23,50,1,100,0,shifted
2026-02-28 08:30,600,40,15,60,5,300,1`);
  assert.equal(r.invalidRows, 2);
  assert.equal(r.invalidCells, 7);
  for (const key of r.columns) {
    assert.equal(r.rows[0][key], null);
    assert.equal(r.stats[key].coverage, 0.5);
  }
  assert.equal(r.kWh, null);
});

test("rejects ambiguity and missing inputs rather than inventing results", () => {
  assert.throws(() => analyzeCSV(""), /为空/);
  assert.throws(() => analyzeCSV("date,watts"), /时间列/);
  assert.throws(() => analyzeCSV("time,power (kWh),temp (°F),PM2.5 (mg\/m³)"), /单位/);
  assert.throws(() => analyzeCSV("time,co2,CO₂ (ppm)"), /重复/);
  assert.throws(() => analyzeCSV('time,co2\n"2026-12-14 10:00,500'), /引号/);
  assert.throws(() => analyzeCSV("time,co2\n2026-12-14 10:00,500"), /两个不同时间/);
  assert.throws(() => analyzeCSV("time,co2\n2026-12-14 10:00,\n2026-12-14 10:10,nan"), /没有有效/);
  assert.throws(() => analyzeCSV("time,co2", { tariff: -1 }), /电价/);
  assert.throws(() => analyzeCSV("time,co2", { endHour: 8 }), /时段/);
});
