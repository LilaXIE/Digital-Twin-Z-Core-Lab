// Single-zone, wall-clock analysis. No network, browser timezone or current time.
// All timestamps use UTC *fields* as a neutral representation of the CSV clock.
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const METRICS = ["co2", "pm25", "temp", "rh", "people", "watts", "ahu"];

// Only match complete room-level headings. The native ZB202-room export includes
// per-sensor columns alongside the room median; those must not replace the median.
const headings = [
  ["timestamp", /^(?:time|timestamp|datetime|日期时间|日期時間|时间|時間)(?:香港|hongkong|hkt)?$/],
  ["co2", /^(?:co2|二氧化碳)(?:ppm|ppmv)?$/],
  ["pm25", /^pm2\.?5(?:ug\/?m3)?$/],
  ["temp", /^(?:temp|temperature|温度|溫度)(?:°?c)?$/],
  ["rh", /^(?:rh|humidity|relativehumidity|湿度|濕度|相对湿度|相對濕度)(?:%|%rh)?$/],
  ["people", /^(?:people|occupants|occupancy|人数|人數)(?:count|人)?$/],
  ["watts", /^(?:watts|power|plugpower|plug|socketpower|插座功率|插座总功率|插座總功率|功率)(?:kw|w)?$/],
  ["ahu", /^(?:ahu|ahustatus|ahustate|ahurunning|ahu状态|ahu狀態|空调机组状态|空調機組狀態)(?:0\/1)?$/],
];

function mapHeaders(headers) {
  const fields = new Map();
  headers.forEach((label, index) => {
    const name = label.normalize("NFKC").toLowerCase().replaceAll("μ", "u").replace(/[\s()[\]_-]/g, "")
      .replace(/^(演示数据|示範數據|demodata)·/, "");
    const key = headings.find(([, pattern]) => pattern.test(name))?.[0];
    if (!key) return; // Unrelated columns and unsupported units are never used.
    if (fields.has(key)) throw new Error(`列名重复：${key}。请只保留一个区域的同一指标。`);
    fields.set(key, { index, factor: key === "watts" && name.endsWith("kw") ? 1000 : 1 });
  });
  if (!fields.has("timestamp")) throw new Error("未找到时间列。请使用 timestamp，格式为 YYYY-MM-DD HH:mm。");
  if (fields.size < 2) throw new Error("未识别到可用指标。请核对列名和单位，功率使用 W 或 kW，不能使用累计电量 kWh。");
  return fields;
}

// Stream records so that quoted commas, quotes and CR/LF are unambiguous,
// including in ignored columns. Reject malformed quoting rather than shifting data.
function* records(text) {
  let row = [], cell = "", quoted = false, closed = false;
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i <= text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === undefined) throw new Error("CSV 引号未闭合，请检查文件。");
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (c === "," || c === "\n" || c === "\r" || c === undefined) {
      row.push(cell.trim());
      closed = false;
      cell = "";
      if (c === ",") continue;
      if (row.some(Boolean)) yield row;
      row = [];
    } else if (c === '"' && !closed && !cell.trim()) {
      quoted = true;
      cell = "";
    } else {
      if (c === '"' || (closed && !/\s/.test(c))) throw new Error("CSV 引号格式有误，请检查文件。");
      cell += c;
    }
  }
}

function wallClock(value) {
  const match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/.exec(value);
  if (!match) return null;
  const [, y, m, d, h, min] = match.map(Number);
  const sec = Number(match[6] ?? 0);
  if (h > 23 || min > 59 || sec > 59) return null;
  const t = Date.UTC(y, m - 1, d, h, min, sec, Number((match[7] || "").padEnd(3, "0")));
  const date = new Date(t);
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return t;
}

function reading(key, text, factor) {
  if (key === "ahu") {
    if (/^(?:on|true|开|開|运行|運行|开启|開啟)$/i.test(text)) return 1;
    if (/^(?:off|false|关|關|停机|停機|关闭|關閉)$/i.test(text)) return 0;
  }
  if (!/^[+-]?(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) return null;
  const v = Number(text.replaceAll(",", "")) * factor;
  if (!Number.isFinite(v) || Math.abs(v) > Number.MAX_SAFE_INTEGER) return null;
  // Reject invalid ranges, never clamp a bad measurement to a "good" reading.
  if (key === "temp") return v >= -100 && v <= 100 ? v : null;
  if (v < 0) return null;
  if (key === "co2" && (v === 0 || v > 1e6)) return null;
  if (key === "rh" && v > 100) return null;
  if (key === "people" && !Number.isInteger(v)) return null;
  if (key === "ahu" && v !== 0 && v !== 1) return null;
  return v;
}

function parse(text) {
  const source = records(text);
  const headers = source.next().value ?? [];
  const fields = mapHeaders(headers);
  const columns = METRICS.filter(key => fields.has(key));
  const points = new Map();
  let invalidRows = 0, invalidCells = 0, duplicates = 0;
  for (const cells of source) {
    if (cells.length !== headers.length) { invalidRows++; continue; }
    const t = wallClock(cells[fields.get("timestamp").index] ?? "");
    if (t === null) { invalidRows++; continue; }
    let row = points.get(t);
    if (row) duplicates++;
    else {
      row = { t, co2: null, pm25: null, temp: null, rh: null, people: null, watts: null, ahu: null };
      points.set(t, row);
    }
    for (const key of columns) {
      const { index, factor } = fields.get(key);
      const value = reading(key, cells[index] ?? "", factor);
      if (value === null) invalidCells++;
      else if (row[key] === null) row[key] = value;
      else if (row[key] !== value && !Number.isNaN(row[key])) {
        // A conflicting duplicate invalidates this metric even if repeated again.
        row[key] = NaN;
        invalidCells++;
      }
    }
  }
  if (points.size < 2) throw new Error("至少需要两个不同时间的有效采样点。请使用表内本地时间 YYYY-MM-DD HH:mm。");
  const rows = Array.from(points.values()).sort((a, b) => a.t - b.t);
  for (const row of rows) for (const key of columns) if (Number.isNaN(row[key])) row[key] = null;
  return { rows, columns, invalidRows, invalidCells, duplicates };
}

// Mode resists occasional long gaps. Ties prefer the smaller interval so a gap
// cannot silently replace a shorter, equally plausible cadence.
function cadence(rows) {
  const frequencies = new Map();
  let best = Infinity, top = 0;
  for (let i = 1; i < rows.length; i++) {
    const delta = rows[i].t - rows[i - 1].t;
    const count = (frequencies.get(delta) ?? 0) + 1;
    frequencies.set(delta, count);
    if (count > top || (count === top && delta < best)) { best = delta; top = count; }
  }
  if (best > DAY) throw new Error("采样点间隔过长，请导入一天内有多条记录的分时数据。");
  return best;
}

// Split at actual schedule boundaries, including midnight. An overnight shift
// belongs to the weekday on which it began (e.g. Friday 22:00 to Saturday 06:00).
function outsideMs(start, end, schedule) {
  const { startHour, endHour, weekdaysOnly } = schedule;
  let outside = end - start;
  const night = endHour < startHour;
  const firstDay = Math.floor(start / DAY) * DAY - (night ? DAY : 0);
  for (let d = firstDay; d < end; d += DAY) {
    if (weekdaysOnly && [0, 6].includes(new Date(d).getUTCDay())) continue;
    const from = Math.max(start, d + startHour * HOUR);
    const to = Math.min(end, d + endHour * HOUR + (night ? DAY : 0));
    outside -= Math.max(0, to - from);
  }
  return outside;
}

function summarize(rows, key, expected) {
  let min = Infinity, max = -Infinity, count = 0, sum = 0;
  for (const row of rows) {
    const v = row[key];
    if (v === null) continue;
    min = Math.min(min, v);
    max = Math.max(max, v);
    sum += v;
    count++;
  }
  return { min: count ? min : null, max: count ? max : null, mean: count ? sum / count : null, count, coverage: count / expected };
}

/**
 * Analyze one local CSV. Coverage counts timestamp slots from first to last.
 * Ordinary CSV readings use left-edge power for contiguous intervals only.
 * The twin can additionally identify completed Flux mean windows. Each such
 * reading has its own exact width, including the last one or one before a gap.
 * Absent readings are never zeroes.
 * Off-schedule cost is a screening ceiling on the observed load, not savings.
 */
export function analyzeCSV(text, { tariff = 1.5, startHour = 8, endHour = 18, weekdaysOnly = true, bridgeStepMinutes, sampledStepMinutes } = {}) {
  if (typeof text !== "string" || !text.trim()) throw new Error("CSV 文件为空。");
  if (!Number.isFinite(tariff) || tariff < 0) throw new Error("电价必须为非负数。");
  if (!Number.isFinite(startHour) || !Number.isFinite(endHour) || startHour < 0 || startHour >= 24
      || endHour < 0 || endHour > 24 || startHour === endHour) throw new Error("请检查工作时段，开始和结束时间不能相同。");
  const data = parse(text);
  const { rows } = data;
  const sampled = sampledStepMinutes != null;
  if (sampled && (bridgeStepMinutes != null || ![20,72].includes(sampledStepMinutes))) throw new Error("无效的历史抽样窗口。");
  const windowed = bridgeStepMinutes != null || sampled;
  if (!sampled && windowed && (!Number.isInteger(bridgeStepMinutes) || bridgeStepMinutes < 1 || bridgeStepMinutes > 60)) {
    throw new Error("无法确认房间历史的时间间隔。");
  }
  const step = windowed ? (sampledStepMinutes ?? bridgeStepMinutes) * 60000 : cadence(rows);
  const schedule = { startHour, endHour, weekdaysOnly };
  // Sum durations before converting to hours (a 10-minute interval is 1/6 h).
  let missing = 0, gaps = 0, includedMs = 0, powerMs = 0, offMs = 0, offPowerMs = 0;
  let wattMs = 0, offWattMs = 0, offAhuMs = null;
  for (const [i, row] of rows.entries()) {
    const spacing = (rows[i + 1]?.t ?? row.t) - row.t;
    if (windowed && spacing % step !== 0) throw new Error("房间历史时间点与数据桥声明的窗口不一致。");
    const duration = windowed ? step : spacing;
    const end = row.t + duration;
    row.off = outsideMs(row.t, row.t + 1, schedule) > 0;
    row.hours = row.offHours = 0;
    if (spacing > 1.5 * step) {
      missing += Math.round(spacing / step) - 1;
      gaps++;
      row.gapAfter = true;
      if (!windowed) continue;
    }
    if (!duration) continue;
    const outside = outsideMs(row.t, end, schedule);
    // A last-of-window sample identifies an observation, not a mean power
    // or duration. For off-hours comparisons omit schedule-straddling bins.
    if (sampled) {
      row.sampled = true;
      row.off = outside === duration;
      row.crossesSchedule = outside > 0 && outside < duration;
      continue;
    }
    row.hours = duration / HOUR;
    row.offHours = outside / HOUR;
    includedMs += duration;
    offMs += outside;
    if (row.watts !== null) {
      wattMs += row.watts * duration;
      offWattMs += row.watts * outside;
      powerMs += duration;
      offPowerMs += outside;
    }
    if (row.ahu !== null && outside > 0) offAhuMs = (offAhuMs ?? 0) + row.ahu * outside;
  }
  const expected = rows.length + missing;
  const emptyRows = rows.filter(row=>!data.columns.some(k=>Number.isFinite(row[k]))).length;
  const stats = Object.fromEntries(METRICS.map(key => [key, summarize(rows, key, expected)]));
  if (!data.columns.some(key => stats[key].count)) throw new Error("没有有效指标读数，请核对数值、列名和单位。");
  const kWh = powerMs ? wattMs / (1000 * HOUR) : null;
  const offKWh = offPowerMs ? offWattMs / (1000 * HOUR) : null;
  return {
    ...data, start: rows[0].t, end: rows.at(-1).t + (windowed ? step : 0), stepMinutes: step / 60000,
    bridgeStepMinutes, sampled, emptyRows, expected,
    coverage: (rows.length-emptyRows) / expected, missing, gaps, stats,
    includedHours: includedMs / HOUR, powerHours: powerMs / HOUR,
    offHours: offMs / HOUR, offPowerHours: offPowerMs / HOUR,
    offAhuHours: offAhuMs === null ? null : offAhuMs / HOUR,
    kWh, offKWh, offCost: offKWh === null ? null : offKWh * tariff,
  };
}
