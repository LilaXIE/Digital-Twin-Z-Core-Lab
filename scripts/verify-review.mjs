// Live acceptance test. Only historical read requests to the local visitor monitor.
// node scripts/verify-review.mjs [24h] [7d] [30d] [--candidate] [--built] [--legacy] [--force]
import assert from "node:assert/strict";
import { WebSocket } from "ws";
import { SITE } from "../web/src/twin/config/site.js";
import { loadRange } from "../web/src/twin/data/diagnostic-history.js";
import { makeSnapshot, sourceAt } from "../web/src/shared/review-snapshot.js";
import { analyzeCSV } from "../web/src/review/engine.js";
import { defaults, stamp, metrics, fmt, pct, schedule } from "../web/src/review/findings.js";
import { periodEvidence, findingsFor, REVIEW_KEYS, MIN_PAIRS } from "../web/src/review/period.js";

const args = process.argv.slice(2).filter(v=>!["--candidate","--built","--legacy"].includes(v));
const alternate=process.argv.includes("--candidate"), built=process.argv.includes("--built");
const uiPort=alternate ? (built ? 5208 : 5206) : (built ? 5204 : 5202);
const bridgePort=alternate ? (built ? 8800 : 8798) : (built ? 8794 : 8792);
let batch=false;
const force = args.includes("--force");
const ranges = new Map([["24h",1],["1",1],["7d",7],["7",7],["30d",30],["30",30]]);
const days = [...new Set(args.filter(x => x !== "--force").map(x => ranges.get(x)))];
if (args.includes("--help") || days.includes(undefined)) {
  console.log("node scripts/verify-review.mjs [24h] [7d] [30d] [--candidate] [--built] [--legacy] [--force]\n默认检查全部时段。--force 跳过监测服务的历史缓存。");
  process.exit(args.includes("--help") ? 0 : 2);
}
globalThis.window = { location: { search: "?lang=zh" }, matchMedia: () => ({ addEventListener() {} }) };
const { roomSeries } = await import("../web/src/twin/data/derived.js");
const [startHour,endHour] = SITE.energySchedule.sockets.weekday[0].map(t => Number(t.split(":")[0]));
const p = { ...defaults, startHour, endHour };
const HK = 8 * 3600000;
const log = console.log;
const elapsed = start => Math.round(performance.now() - start) + " ms";
const signed = value => (value>0 ? "+" : "") + fmt(value,2);
const reason = code => /^(busy|timeout|offline|empty|unsupported|queue-full|mismatch|request)$/.test(code) ? code : "request";
const WEEK = 7 * 86400000;

// Rebuild the actual matched cohort separately from periodEvidence. A median
// of pair differences generally differs from a difference of two medians.
function verifyPairs(a, snap, key, pairs) {
  const before = [], after = [];
  const rows = new Map(a.rows.map(row => [row.t,row]));
  for (const row of a.rows) {
    if (row.t < a.end-WEEK) continue;
    const prev = rows.get(row.t-WEEK);
    const ids = snap.membership.get(row.t)?.[key];
    if (!ids || ids !== snap.membership.get(prev?.t)?.[key]) continue;
    if (key === "pm25" ? ids !== "AM308-01" :
        key === "watts" ? ids.split("|").length !== snap.sockets : ids.split("|").length < 3) continue;
    if (!Number.isFinite(prev?.[key]) || !Number.isFinite(row[key])) continue;
    before.push(prev[key]);
    after.push(row[key]);
  }
  assert(pairs && pairs.total*a.stepMinutes*60000===WEEK && pairs.count===before.length &&
    pairs.enough===(pairs.count/pairs.total>=MIN_PAIRS), "配对覆盖错误 "+key);
  const middle = xs => {
    if (!pairs.enough) return null;
    const sorted = xs.slice().sort((x,y)=>x-y);
    return (sorted[Math.floor(xs.length/2)] + sorted[Math.floor((xs.length-1)/2)]) / 2;
  };
  assert(pairs.before===middle(before) && pairs.now===middle(after) &&
    pairs.delta===middle(after.map((x,i)=>x-before[i])), "配对中位数错误 "+key);
}
let serial = 0;
const ws = new WebSocket("ws://127.0.0.1:"+bridgePort, {origin:"http://127.0.0.1:"+uiPort,handshakeTimeout:5000});
ws.on("error", () => {}); // Pending requests handle and report transport errors.

// One outstanding historical request. Never treat unsolicited telemetry as a reply.
function receive(type, request, timeout) {
  return new Promise(resolve => {
    function finish(value) {
      clearTimeout(timer);
      ws.off("message", onMessage);
      ws.off("close", offline);
      ws.off("error", offline);
      resolve(value);
    }
    function offline() { finish({error:"offline"}); }
    function onMessage(raw) {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (msg?.type !== type || (request && msg.requestId !== request.requestId)) return;
      if (request?.deviceId && (msg.deviceId !== request.deviceId || msg.hours !== request.hours)) {
        return finish({error:"mismatch"});
      }
      finish(msg);
    }
    const timer = setTimeout(() => finish({error:"timeout"}), timeout);
    ws.on("message", onMessage).once("close", offline).once("error", offline);
    if (request) {
      if (ws.readyState !== WebSocket.OPEN) return offline();
      ws.send(JSON.stringify(request), error => { if (error) offline(); });
    }
  });
}

async function verify(days) {
  const started = performance.now();
  let hits = 0, requests = 0, failed = 0;
  async function query(hours, deviceId) {
    const type = deviceId ? "sensor-history" : "room-history";
    const requestId = "diagnostic-verify-" + (++serial);
    const fields = deviceId ? {deviceId,force} : {stepMinutes:20,force};
    const t = performance.now();
    const reply = await receive(type, {type:type+"-request",requestId,hours,...fields}, deviceId ? 35000 : 70000);
    let error = reply.error || reply.particleError;
    const cached = reply.cachedAt != null;
    if (cached) {
      hits++;
      const step = deviceId ? hours * 6000 : 20 * 60000;
      const now = Date.now();
      if (force || error || !Number.isSafeInteger(reply.cachedAt) ||
        now < reply.cachedAt || now - reply.cachedAt >= (deviceId ? 300000 : 45000) ||
        (!deviceId && reply.stop!==Math.ceil(now/step)*step) ||
        reply.completedThrough !== Math.floor(reply.cachedAt / step)*step ||
        reply.completedThrough !== Math.floor(now / step)*step) error = "mismatch";
    }
    if (error) failed++;
    log("  #"+(++requests), deviceId || "ZB202", hours+"h", elapsed(t),
      cached ? "命中缓存" : "无缓存命中", error ? "失败 "+reason(error) : "成功");
    return error==="mismatch" ? {error} : reply;
  }
  const provider = {kind:"live", isOpen:() => ws.readyState === WebSocket.OPEN,
    supportsHistoryGrid:()=>batch,
    async requestDiagnosticRange(days,stop) {
      const t = performance.now(), requestId="diagnostic-verify-"+(++serial);
      const reply=await receive("diagnostic-history",{type:"diagnostic-history-request",requestId,days,stop,force},34000);
      if (reply.cached) hits++;
      log("  #"+(++requests),"批量",days+"d",elapsed(t),reply.error?"切回逐台读取 "+reason(reply.error):reply.cached?"复用完整时段":"新读取");
      return reply;
    },
    requestDiagnosticSensor:(id,hours) => query(hours,id)};
  log("\n"+(days===1 ? "24h" : days+"d"));
  try {
    const sampled = days !== 1;
    const history = sampled ? await loadRange(provider,days,{force}) : await query(24);
    assert(!history.error, "历史请求失败");
    for (const id of history.failed || []) log("  设备不可用",id,reason(history.failureReasons[id]));
    const snapshot = makeSnapshot(history,roomSeries,false);
    assert(snapshot, "没有可用的已闭合窗口");
    const snap = {...snapshot,history,sampled,days,kind:"site"};
    const opts = sampled ? {sampledStepMinutes:snap.stepMinutes} : {bridgeStepMinutes:snap.stepMinutes};
    const a = analyzeCSV(snap.text,{...p,...opts});
    const period = periodEvidence(a,p,snap);
    const issues = findingsFor(a,p,snap,period);
    const step = a.stepMinutes * 60000;
    const end = history.completedThrough ?? history.stop;
    log(" ",stamp(a.start),"至",stamp(a.end),a.expected+" 窗 × "+a.stepMinutes+" min",
      sampled ? "末次上报" : "均值，PM2.5 "+(history.particleSource || "原生"));
    assert(a.sampled === sampled && !snap.simulated, "数据模式错误");
    assert(history.stop-history.start === days*86400000 && end <= Date.now() &&
      end <= history.stop && history.stop-end <= step, "历史范围或闭合边界错误");
    assert(a.start===history.start+HK && a.end===end+HK && a.expected===period.expected &&
      a.rows.length===a.expected && a.rows.every((r,i)=>r.t===a.start+i*step), "窗口缺行或时间错位");
    log("  发现",issues.length,issues.map(i=>i.key).join(" · ") || "无");
    log("  有效窗口",REVIEW_KEYS.map(k=>metrics[k][0]+" "+a.stats[k].count+"/"+a.expected+" "+pct(a.stats[k].count/a.expected)).join("  "));
    const clipped = sampled && history.requestHours===days*24 &&
      period.devices.every(d=>!snap.membership.get(a.start)?.[d.key]);
    if (clipped) log("  首窗边界不完整，全部",period.devices.length,"个通道排除",
      stamp(a.start)+"–"+stamp(a.start+step),"（保留在分母）");
    for (const {id,key,count,expected} of period.devices) {
      if (count===expected) continue;
      const groups = [];
      for (const {t} of a.rows) {
        if (clipped && t===a.start) continue;
        if (snap.membership.get(t)?.[key]?.split("|").includes(id)) continue;
        if (groups.at(-1)?.end === t) groups.at(-1).end += step;
        else groups.push({start:t,end:t+step});
      }
      assert(groups.reduce((s,r)=>s+(r.end-r.start)/step,Number(clipped))===expected-count,"缺测窗计数不一致");
      if (!groups.length) continue;
      log("  缺测",id,key,count+"/"+expected,"有效",groups.map(g=>stamp(g.start)+"–"+stamp(g.end)).join(", "));
    }
    if (period.partial) assert(issues.some(i=>i.key==="coverage"),"未提示部分缺测");
    else log("  设备通道全部覆盖");
    for (const {key,pairs} of Object.values(period.profiles)) {
      if (days!==30) {
        assert(!pairs,"不足两周仍生成周对照");
        continue;
      }
      verifyPairs(a,snap,key,pairs);
      log("  同设备同周时段",key,pairs.count+"/"+pairs.total,
        pairs.enough ? "前后中位数 "+fmt(pairs.before,2)+" → "+fmt(pairs.now,2)+"，配对差中位数 "+signed(pairs.delta)+" "+metrics[key][1] : "不足以比较");
    }
    if (sampled) {
      const run = period.runs[0];
      log("  连续偏离",period.runs.length,"段",
        run ? "最长 "+run.key+" "+run.count+" 窗 "+stamp(run.start)+"–"+stamp(run.end)+"，峰值偏差 "+signed(run.delta)+" "+metrics[run.key][1] : "无");
      assert(period.runs.every(r=>r.count>=3 && r.count<=run.count && r.count*step===r.end-r.start),"连续偏离窗口异常");
      assert([a.kWh,a.offKWh,a.offCost,a.offAhuHours].every(x=>x===null) &&
        !a.includedHours && !a.powerHours && !a.offHours && !a.offPowerHours && !period.plugs.length, "抽样数据被错误积分");
      log("  已核验抽样不累计能耗、时长或电费");
    }
    assert(!history.particleError && !history.failed?.length && !period.missingDevices.length &&
      !period.lost.length && snap.unreportedSockets.length===0, "设备或指标缺失");
    assert(period.devices.every(d=>d.count/d.expected>=MIN_PAIRS),"单设备通道覆盖不足");
    assert(REVIEW_KEYS.every(k=>a.stats[k].count/a.expected>=MIN_PAIRS &&
      (days!==30 || period.profiles[k]?.pairs?.enough)), "有效窗口或配对覆盖不足");
    for (const row of a.rows) {
      const plugs = sourceAt(history,"watts",row.t);
      if (!plugs.length) assert(row.watts===null && snap.missingPlugs.has(row.t),"缺测窗口计入功率");
      else assert(plugs.length===snap.sockets && Number.isFinite(row.watts) &&
        Math.abs(row.watts-plugs.reduce((s,x)=>s+x.value,0))<=0.000501,"插座功率不守恒");
    }
    log("  功率分项守恒",snap.sockets,"个插座，排除",snap.missingPlugs.size,"个不完整窗口");
    if (!sampled) {
      assert(period.plugs.length===snap.sockets && a.powerHours>0, "无有效插座分项");
      for (const k of ["kWh","offKWh"]) {
        const sum = period.plugs.reduce((s,x)=>s+x[k],0);
        if (k==="offKWh" && !a.offPowerHours) {
          assert(a[k]===null && sum===0, "无排程外样本却记录能耗");
          continue;
        }
        assert(Number.isFinite(a[k]) && Math.abs(sum-a[k])<=a.powerHours*0.000501/1000,"分项电量不守恒");
        log("  "+k,"分项合计",fmt(sum,5),"房间总计",fmt(a[k],5));
      }
    }
    log("  通过");
  } finally {
    log("  请求",requests,"命中",hits,"失败尝试",failed,"耗时",elapsed(started));
  }
}

const started = performance.now();
try {
  const status = await receive("control-status",null,7000);
  assert(status.readOnly===true && status.monitor===true,"本机 "+bridgePort+" 只读监测服务不可用");
  if(!process.argv.includes("--legacy")) batch=(await receive("bridge-status",null,15000)).features?.diagnosticGrid===1;
  log("ZB202 只读核验 · 香港时间 ·",schedule(p),"· 最低有效及配对覆盖",pct(MIN_PAIRS));
  for (const n of days.length ? days : [1,7,30]) {
    try { await verify(n); }
    catch (error) {
      process.exitCode = 1;
      console.error("  未通过",error instanceof assert.AssertionError ? error.message : reason(error.code));
    }
  }
} catch (error) {
  process.exitCode = 1;
  console.error(error.message);
} finally {
  ws.terminate();
  log("\n共",serial,"次请求，总耗时",elapsed(started));
}
