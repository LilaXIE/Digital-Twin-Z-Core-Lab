import test from "node:test";
import assert from "node:assert/strict";
import { analyzeCSV } from "../web/src/review/engine.js";
import { defaults, findIssues } from "../web/src/review/findings.js";
import { periodEvidence, findingsFor } from "../web/src/review/period.js";
import {
  caseCsv, caseCsvCell, caseSummary, hkDate, isOpen, latest, loggedTime,
  matchCase, observation, overdue, prepareCase, readCases, retest, saveCase, windowTime,
} from "../web/src/review/cases.js";

const now = Date.parse("2026-12-14T16:00:00Z");
const initial = { owner: "Facilities", status: "open", due: "2026-12-15", action: "Check the sensor", note: "" };
const resolved = { ...initial, status: "closed", note: "Cross-checked with the independent meter." };

function book() {
  const values = new Map();
  return {values, getItem:k => values.get(k) ?? null, setItem:(k,v) => values.set(k,v)};
}
function context(date = "2026-12-14", value = 49) {
  const p = { ...defaults, endHour: 20 };
  const a = analyzeCSV(`timestamp,pm25,watts,co2,ahu
${date} 21:00,${value},150,900,1
${date} 21:20,${value},0,1100,0
${date} 21:40,${value},,600,1`, { ...p, bridgeStepMinutes: 20 });
  return { a, p, name: "ZB202", source: "20 min", capturedAt: "2026-12-14T15:00:00Z",
    sources: {pm25:["AM308-01"], watts:["WS523-02","WS523-01"], co2:["AM308-01","AM103-07"]}, issues: findIssues(a,p) };
}
function start(kind = "site", fields = initial, ctx = context(), key = "pm25") {
  const storage = book();
  const draft = prepareCase(ctx, kind, key);
  const {item, error} = saveCase(draft, fields, {storage, now});
  assert.ifError(error);
  return {storage, draft, item};
}

test("work orders stay open through a rolling window and remain isolated by source", () => {
  const {storage, item} = start();
  const next = prepareCase(context("2026-12-15"), "site", "pm25");
  assert.equal(matchCase(readCases("site", storage).items, next).id, item.id);
  assert.equal(saveCase(next, initial, {storage}).error, "duplicate");
  for (const kind of ["demo","file"]) {
    assert.deepEqual(readCases(kind, storage).items, []);
    assert.ok(saveCase(prepareCase(context(), kind, "pm25"), initial, {storage}).item);
  }
  assert.deepEqual(caseSummary("site", storage, "2026-12-15"), {open:1, overdue:0, total:1});
  assert.equal(JSON.stringify(item).includes('"rows"'),false);
});

test("HKT due dates and work logs roll over once, observation wall time does not shift", () => {
  const {item, storage} = start();
  assert.equal(hkDate(now - 1), "2026-12-14");
  assert.equal(hkDate(now), "2026-12-15");
  assert.equal(hkDate(now,1), "2026-12-16");
  assert.equal(hkDate(Date.parse("2028-02-28T16:00:00Z")), "2028-02-29");
  assert.equal(loggedTime(now), "2026-12-15 00:00");
  assert.equal(windowTime(item.base.start), "2026-12-14 21:00");
  assert.equal(overdue(item, "2026-12-15"), false);
  assert.equal(overdue(item, "2026-12-16"), true);
  assert.deepEqual(caseSummary("site", storage, "2026-12-16"), {open:1, overdue:1, total:1});
});

test("retests can retain a subsequent valid zero even when the warning has disappeared", () => {
  const {storage, item} = start();
  const ctx = context("2026-12-15", 0);
  assert.equal(ctx.issues.some(i => i.key === "pm25"), false);
  const follow = retest(item, ctx, "site");
  assert.equal(follow.observation.measure.value, 0);
  assert.equal(follow.observation.measure.high, 0);
  const next = saveCase(item, {...initial, status:"retest", ...follow}, {storage,now:now+1}).item;
  assert.equal(isOpen(next), true);
  assert.equal(next.base.measure.value, 49);
  assert.equal(next.events.length, 2);
  assert.equal(retest(next,ctx,"site").reason,"overlap");
  assert.equal(saveCase(next, {...resolved,...follow}, {storage,now:now+2}).error,"overlap");
  assert.equal(saveCase(next, {...resolved,note:" "}, {storage,now:now+2}).error,"evidence");
  const done = saveCase(next, resolved, {storage,now:now+2}).item;
  assert.equal(isOpen(done), false);
  assert.equal(overdue(done, "2030-01-01"), false);
  assert.equal(done.events[1].observation.measure.value, 0);
  assert.deepEqual(readCases("site", storage).items[0].base, item.base);
  assert.equal(item.events.length, 1);
});

test("incompatible windows, methods, devices, settings or sources never attach as a retest", () => {
  const {item} = start();
  const next = context("2026-12-15");
  assert.equal(retest(item,null,"site").reason,"absent");
  assert.equal(retest(item,next,"demo").reason,"scope");
  assert.equal(retest(item,context(),"site").reason,"overlap");
  assert.equal(retest(item,context("2026-12-13"),"site").reason,"overlap");
  assert.equal(retest(item,{...next,a:{...next.a,start:item.base.end-1}},"site").reason,"overlap");
  assert.equal(retest(item,{...next,sampled:true},"site").reason,"method");
  assert.equal(retest(item,{...next,a:{...next.a,stepMinutes:30}},"site").reason,"method");
  assert.equal(retest(item,{...next,p:{...next.p,pm25:65}},"site").reason,"method");
  assert.equal(retest(item,{...next,sources:{pm25:["AM308-02"]}},"site").reason,"devices");
  assert.equal(retest(start("file").item,next,"file").reason,"unbound");
  const copy = {...next,name:"another file.csv"};
  assert.equal(retest(start("file").item,copy,"file").reason,"scope");
  assert.equal(matchCase([start("file").item],prepareCase(copy,"file","pm25")),undefined);
});

test("sampled power stays in watts, missing intervals excluded and no generated savings", () => {
  const ctx = context();
  const regular = observation(ctx,"watts");
  assert.equal(regular.measure.type,"energy");
  assert.equal(regular.measure.hours, 2/3);
  assert.equal(regular.measure.value, 0.05);
  const sampled = observation({...ctx,sampled:true},"meter");
  assert.deepEqual(sampled.measure,{type:"samplePower",value:75,peak:150,count:2,schedule:[8,20,true]});
  assert.deepEqual(sampled.sensors,["WS523-01","WS523-02"]);
  assert.equal(observation({...ctx,sampled:true},"ahu").measure,null);
  assert.equal(observation(ctx,"data").measure.invalid,1);
  assert.equal(observation(ctx,"co2").measure.high,1);
  assert.equal(JSON.stringify(sampled).includes("kWh"),false);
  const next = context("2026-12-15");
  next.p.startHour = 9;
  assert.equal(retest(start("site",initial,ctx,"watts").item,next,"site").reason,"method");
});

test("native PM windows cannot silently replace AM308 sampled means", () => {
  const ctx = {...context(),particleSource:"AM308-window-samples"};
  const item = start("site",initial,ctx).item;
  assert.equal(item.base.method,"particleSamples");
  const next = context("2026-12-16");
  assert.equal(retest(item,next,"site").reason,"method");
  assert.equal(retest(item,{...next,particleSource:ctx.particleSource},"site").observation.measure.value,49);
});

function periodContext(date = "2026-12-14", complete = false) {
  const p = {...defaults, endHour:20};
  const a = analyzeCSV(`timestamp,pm25,watts,co2,temp,rh
${date} 21:00,46,150,900,24.2,59
${date} 21:20,45,1,910,24.5,57
${date} 21:40,${complete?48:""},2,940,24.8,58`,{...p,sampledStepMinutes:20});
  const env = ["AM308-01","AM103-05","AM103-06","AM103-07","AM103-08"];
  const plugs = ["WS523-01","WS523-02","WS523-03","WS523-04"];
  const sources = {co2:env,temp:env,rh:env,pm25:["AM308-01"],watts:plugs};
  const membership = new Map(a.rows.map((row,i)=> [row.t,{
    co2:env.join("|"),temp:env.join("|"),rh:env.join("|"),watts:plugs.join("|"),
    pm25: i===2 && !complete ? "" : "AM308-01",
  }]));
  const snap = {history:{requiredSocketIds:plugs},sources,membership};
  const period = periodEvidence(a,p,snap);
  const issues = findingsFor(a,p,snap,period);
  return {a,p,sampled:true,period,issues,sources,name:"ZB202",source:"sampled"};
}

test("period findings retain median plug power, complete groups and partial sensor counts",()=>{
  const ctx = periodContext();
  const meter = start("site",initial,ctx,"meter").item;
  assert.equal(meter.base.measure.value,2);
  assert.equal(meter.base.measure.peak,150);
  assert.equal(meter.base.measure.value,ctx.issues.find(i=>i.key==="meter").mid);
  assert.doesNotMatch(meter.base.detail,/kWh|HK\$/);
  const next = periodContext("2026-12-15",true);
  const air = start("site",initial,ctx,"pm25").item;
  assert.equal(retest(air,next,"site").reason,"partial");
  const c = start("site",initial,ctx,"coverage").item;
  assert.deepEqual(c.base.partial,["AM308-01 [pm25] 2/3"]);
  assert.equal(c.base.measure.value,19);
  assert.equal(retest(c,next,"site").observation.measure.value,20);
  const csv = caseCsv([c],{headers:Array(32).fill("h"),status:s=>s,label:c=>c.title,describe:v=>v.measure.value});
  assert.match(csv,/AM308-01 \[pm25\] 2\/3/);
  assert.equal(csv.trim().split("\r\n")[1].split('","').length,32);
});

test("different baseline-shift metrics do not share cases or evidence",()=>{
  function change(ctx,key,delta){
    const {start,end}=ctx.a;
    const run={key,start,end,delta,count:3,peak:start,ids:ctx.sources[key].join("|")};
    ctx.period.runs=[run];
    ctx.issues=findingsFor(ctx.a,ctx.p,{history:{}},ctx.period);
    return ctx;
  }
  const first = change(periodContext("2026-12-14",true),"co2",-160);
  const second = change(periodContext("2026-12-15",true),"temp",2);
  const {item,storage} = start("site",initial,first,"shift");
  assert.equal(item.base.measure.value,-160);
  const other = prepareCase(second,"site","shift");
  assert.equal(matchCase([item],other),undefined);
  assert.equal(retest(item,second,"site").reason,"method");
  assert.ok(saveCase(other,initial,{storage}).item);
});

test("generic findings keep their evidence and support a human disposition", () => {
  const ctx = context();
  ctx.issues.push({key:"shift",title:"Inspect",evidence:"Source readings changed"});
  const {item,storage} = start("site",initial,ctx,"shift");
  assert.equal(item.base.detail,"Source readings changed");
  assert.equal(item.base.measure,null);
  assert.equal(retest(item,context("2026-12-16"),"site").reason,"absent");
  assert.equal(saveCase(item,{...initial,status:"dismissed"},{storage,now:now+1}).error,"evidence");
  const next = saveCase(item,{...initial,status:"dismissed",note:"Scheduled maintenance."},{storage,now:now+1}).item;
  assert.equal(isOpen(next),false);
  const reopen = saveCase(next,initial,{storage,now:now+2}).item;
  assert.equal(isOpen(reopen),true);
  assert.deepEqual(reopen.events.map(e=>e.status),["open","dismissed","open"]);
});

test("closed work orders do not hide a later recurrence or permit ambiguous duplicate reopening", () => {
  const {storage,item,draft} = start("site",resolved);
  assert.equal(matchCase([item],draft).id,item.id);
  assert.equal(saveCase(draft,initial,{storage,now:now+1}).error,"duplicate");
  const recurrence = prepareCase(context("2026-12-15"),"site","pm25");
  const next = saveCase(recurrence,initial,{storage,now:now+2}).item;
  assert.notEqual(next.id,item.id);
  assert.equal(saveCase(item,initial,{storage,now:now+3}).error,"duplicate");
  assert.deepEqual(caseSummary("site",storage,"2026-12-15"),{open:1,overdue:0,total:2});
});

test("stale editors, clock regression and malformed fields cannot roll back local history", () => {
  const {storage,item} = start();
  assert.equal(saveCase(item,initial,{storage,now}).error,"unchanged");
  assert.equal(saveCase(item,resolved,{storage,now:now-1}).error,"clock");
  assert.equal(saveCase(item,{...initial,due:"2026-02-29"},{storage,now}).error,"due");
  assert.equal(saveCase(item,{...initial,owner:"a".repeat(81)},{storage,now}).error,"length");
  assert.equal(saveCase(item,{...initial,status:"unknown"},{storage,now}).error,"bad");
  const updated = saveCase(item,{...initial,owner:"B"},{storage,now:now+1}).item;
  assert.equal(saveCase(item,resolved,{storage,now:now+2}).error,"conflict");
  assert.equal(latest(readCases("site",storage).items[0]).owner,"B");
  storage.values.clear();
  assert.equal(saveCase(updated,resolved,{storage,now:now+2}).error,"conflict");
});

test("corrupt, blocked and full stores never return a fake success or overwrite existing entries", () => {
  const {storage,item} = start();
  const key = [...storage.values.keys()][0];
  const blocked = { getItem:() => {throw Error("blocked");} };
  assert.equal(readCases("site",blocked).error,"blocked");
  assert.equal(readCases("other",storage).error,"scope");
  const full = {getItem:storage.getItem,setItem:()=>{throw Error("full");}};
  assert.equal(saveCase(item,resolved,{storage:full,now:now+1}).error,"write");
  assert.equal(latest(readCases("site",storage).items[0]).status,"open");
  for (const raw of ["{","null","{}",'["bad"]',JSON.stringify([item,item]),
    JSON.stringify([{...item,kind:"file"}]), JSON.stringify([{...item,events:[]}]),
    JSON.stringify([{...item,base:{...item.base,sensors:"<script>"}}])]) {
    storage.values.set(key,raw);
    assert.equal(caseSummary("site",storage).error,"corrupt");
    assert.equal(saveCase(item,resolved,{storage,now:now+1}).error,"corrupt");
    assert.equal(storage.values.get(key),raw);
  }
});

test("CSV has a row per revision, quotes field breaks and prevents spreadsheet formulas", () => {
  for (const dangerous of ["=1+1","  \ufeff+8","\u200b@x","－3","\0\t-1","＠a","\n=1"," \u0000＝w"]) {
    assert.ok(caseCsvCell(dangerous).startsWith("\"'"));
  }
  assert.equal(caseCsvCell('text,"line"\n2'),'"text,""line""\n2"');
  const {storage,item} = start("site",{...initial,owner:" =claim()",note:"a, b"});
  const next = saveCase(item,{...resolved, ...retest(item,context("2026-12-16"),"site")},{storage,now:now+1}).item;
  const csv = caseCsv([next],{headers:Array(32).fill("h"),status:s=>s,label:c=>c.title,describe:v=>v.measure.value});
  assert.ok(csv.startsWith("\ufeff"));
  assert.equal(csv.split("\r\n").length,4);
  assert.match(csv, /"'=claim\(\)"/);
  assert.match(csv, /"2026-12-16 21:00"/);
  assert.match(csv, /"a, b"/);
  assert.equal(csv.includes('"rows"'),false);
});
