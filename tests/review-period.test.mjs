import assert from "node:assert/strict";
import test from "node:test";
import { defaults } from "../web/src/review/findings.js";
import { analyzeCSV } from "../web/src/review/engine.js";
import { findingsFor, periodEvidence, references, weekPairs } from "../web/src/review/period.js";
import { makeSnapshot, sourceAt } from "../web/src/shared/review-snapshot.js";
import { SITE } from "../web/src/twin/config/site.js";
import { PLUG_IDS } from "../web/src/twin/data/plug-energy.js";

const previous = globalThis.window;
globalThis.window = { location: { search: "?lang=zh" }, matchMedia: () => ({ addEventListener() {} }) };
const { roomSeries } = await import("../web/src/twin/data/derived.js");
if (previous === undefined) delete globalThis.window;
else globalThis.window = previous;

const MINUTE = 60000, DAY = 86400000, HK = 8*3600000;
const monday = Date.UTC(2024,0,1);
const environment = SITE.envSensors.slice(0,3).join("|");
const otherThree = SITE.envSensors.slice(1,4).join("|");
const p = {...defaults, startHour:8, endHour:18, pm25:50};
const close = (a,b) => assert.ok(Math.abs(a-b)<1e-10, a+" ≠ "+b);

// Exactly two weeks of 72-minute windows. Membership is keyed by the window
// start in Hong Kong wall-clock fields, just as it is in a live snapshot.
function fortnight() {
  const membership = new Map();
  const rows = Array.from({length:280}, (_,i) => {
    const t = monday + i*72*MINUTE;
    membership.set(t,{co2:environment, pm25:"AM308-01", watts:PLUG_IDS.join("|")});
    return {t,co2:500,pm25:10,watts:0};
  });
  return {a:{sampled:true,start:monday,end:monday+14*DAY,stepMinutes:72,rows},membership};
}

test("80% permits a comparison, one fewer pair suppresses every summary including the largest change", () => {
  const {a,membership} = fortnight();
  const half = a.rows.length/2;
  // Two medians can fall while most matched windows rise.
  for(let i=0;i<half;i++) {
    const before = i<38 ? 10 : i<76 ? 100 : 200;
    const now = i<38 ? 20 : i<76 ? 110 : 0;
    a.rows[i].watts = before;
    a.rows[i+half].watts = i<112 ? now : null;
  }
  const result = weekPairs(a,"watts",membership);
  assert.equal(result.total,140);
  assert.equal(result.count,112);
  assert.equal(result.enough,true);
  assert.deepEqual([result.before,result.now,result.delta],[100,20,10]);
  assert.equal(result.largest.diff,-200);
  assert.equal(result.largest.t-result.largest.prev,7*DAY);
  membership.get(a.rows[0].t).watts = PLUG_IDS.slice(1).join("|");
  const short = weekPairs(a,"watts",membership);
  assert.equal(short.count,111);
  assert.equal(short.enough,false);
  for(const k of ["before","now","delta","largest"]) assert.equal(short[k],null);
});

test("matching requires the same instruments, sufficient contributors and exact time grid on both sides", () => {
  const {a,membership} = fortnight();
  const ids = i => membership.get(a.rows[i].t);
  ids(140).co2 = otherThree;
  ids(1).co2 = ids(141).co2 = SITE.envSensors.slice(0,2).join("|");
  ids(2).pm25 = ids(142).pm25 = "AM103-05";
  ids(3).watts = ids(143).watts = PLUG_IDS.slice(0,3).join("|");
  a.rows[4].t += MINUTE;
  a.rows[145].co2 = NaN;
  assert.equal(weekPairs(a,"co2",membership).count,136);
  assert.equal(weekPairs(a,"watts",membership).count,138);
  assert.equal(weekPairs(a,"pm25",membership).count,138);
  for(const invalid of [{sampled:false},{stepMinutes:71},{start:a.start+72*MINUTE}]) {
    assert.equal(weekPairs({...a,...invalid},"co2",membership),null);
  }
  for(const end of [a.end+72*MINUTE,a.end-MINUTE]) assert.equal(weekPairs(a,"pm25",membership,end),null);
  assert.equal(weekPairs(a,"co2",null),null);
});

// A baseline may only borrow from earlier dates with the same day type,
// wall-clock slot and contributors. Monday to Thursday seed each Friday slot.
function baseline(friday, options={}) {
  const {key="pm25", prior=[40,40,40,40], ids=()=>"AM308-01"} = options;
  const membership = new Map(), rows = [];
  for (let day=0;day<5;day++) {
    for(let i=0;i<friday.length;i++) {
      const t = monday+day*DAY+i*20*MINUTE;
      const value = day===4 ? friday[i] : prior[day];
      if (value===undefined) continue;
      rows.push({t,[key]:value});
      membership.set(t,{[key]:ids(i,day)});
    }
  }
  return {a:{rows,sampled:true,stepMinutes:20},membership};
}

test("median and MAD use four strictly prior observations, a strict radius and no future data", () => {
  const {a,membership} = baseline([65,66,67,68],{prior:[0,10,30,40]});
  const t = monday+4*DAY;
  const first = references(a,"pm25",membership);
  assert.equal(first.ref.size,4);
  assert.deepEqual(first.ref.get(t),{n:4,center:20,mad:15,radius:45,gap:45});
  assert.equal(first.runs.length,1);
  assert.equal(first.runs[0].start,t+20*MINUTE);
  assert.equal(first.runs[0].count,3);
  assert.equal(first.runs[0].delta,48);
  for (const day of [5,6,7]) {
    const later = monday+day*DAY;
    a.rows.push({t:later,pm25:9000});
    membership.set(later,{pm25:"AM308-01"});
  }
  const after = references(a,"pm25",membership);
  assert.deepEqual(after.ref.get(t),first.ref.get(t));
  assert.deepEqual(after.runs,first.runs);
  assert.equal(after.ref.has(monday+5*DAY),false);
  assert.equal(after.ref.has(monday+6*DAY),false);
  assert.equal(after.ref.get(monday+7*DAY).n,5);
  assert.equal(references({...a,sampled:false},"pm25",membership).ref.size,0);
});

test("dropouts, absent ticks, sign changes and the instrument floor interrupt anomaly runs", () => {
  const samples = [80,80,null,80,80,undefined,80,80,55,80,80,80,10,5,0,80,80];
  const {a,membership} = baseline(samples);
  const {ref,runs} = references(a,"pm25",membership);
  const t = i => monday+4*DAY+i*20*MINUTE;
  assert.equal(ref.get(t(8)).radius,15); // MAD is zero, the floor still applies.
  assert.deepEqual(runs.map(r=>[r.start,r.end,r.sign,r.count,r.peak,r.delta]),[
    [t(9),t(12),1,3,t(9),40],
    [t(12),t(15),-1,3,t(14),-40],
  ]);
});

test("reference history and contiguous runs never mix different masks of equal size", () => {
  const {a,membership} = baseline([900,900,900,900,900],{
    key:"co2",prior:[500,500,500,500],
    ids:(slot,day)=>slot===4 && day===4 ? environment : slot<2 ? environment : otherThree,
  });
  const {ref,runs} = references(a,"co2",membership);
  assert.equal(ref.size,4);
  assert.equal(ref.has(monday+4*DAY+4*20*MINUTE),false);
  assert.deepEqual(runs,[]);
});

function history({sampled=false, start=monday, stepMinutes=20, count=4}={}) {
  const step = stepMinutes*MINUTE;
  const series = value => Array.from({length:count},(_,i)=>[start+(i+1)*step,value]);
  const sensors = Object.fromEntries(SITE.envSensors.map(id=>[id,{
    co2:series(500),temperature:series(23),humidity:series(55),
  }]));
  sensors["AM308-01"].pm25 = series(10);
  const sockets = Object.fromEntries(PLUG_IDS.map((id,i)=>[id,series(30*i)]));
  const stop = start+count*step;
  const mode = sampled ? {kind:"sampled",aggregation:"last"} : {type:"room-history",completedThrough:stop};
  return {...mode,start,stop,stepMinutes,sensors,sockets,requiredSocketIds:[...PLUG_IDS]};
}

function inspect(h, now=h.stop) {
  const snap = {...makeSnapshot(h,roomSeries,false,now),history:h,kind:"site",sampled:h.kind==="sampled"};
  const options = snap.sampled ? {sampledStepMinutes:snap.stepMinutes} : {bridgeStepMinutes:snap.stepMinutes};
  const a = analyzeCSV(snap.text,{...p,...options});
  const period = periodEvidence(a,p,snap);
  return {a,period,snap,issues:findingsFor(a,p,snap,period)};
}

test("closed first/last gaps remain in the denominator across Hong Kong midnight; late replies cannot advance the cutoff", () => {
  const h = history({start:monday+940*MINUTE,count:6});
  const step = 20*MINUTE;
  h.completedThrough = h.start+5*step;
  const pm = h.sensors["AM308-01"].pm25;
  h.sensors = {"AM308-01":{pm25:[pm[1],pm[3],[pm[4][0]-1,999],pm[5]]}};
  h.sockets = {};
  const {a,period,snap} = inspect(h,h.stop+DAY);
  assert.equal(a.start,h.start+HK);
  assert.equal(a.end,h.completedThrough+HK);
  assert.equal(a.expected,5);
  assert.equal(a.emptyRows,3);
  assert.equal(a.coverage,2/5);
  assert.equal(a.stats.pm25.coverage,2/5);
  assert.deepEqual(a.rows.map(r=>r.pm25),[null,10,null,10,null]);
  assert.deepEqual(period.profiles.pm25.days.map(d=>[d.id,d.count,d.expected,d.median]),[
    ["2024-01-01",0,1,null],["2024-01-02",2,4,10],
  ]);
  assert.equal(period.profiles.pm25.validDays,1);
  assert.equal(snap.membership.size,5);
  assert.deepEqual(sourceAt(h,"pm25",a.end,false,h.stop+DAY),[]);
  assert.equal(inspect(h,h.completedThrough-1).a.expected,4);
});

test("a conflicting channel is visible even when every aggregate is available", () => {
  const h = history();
  const id = SITE.envSensors[0];
  const readings = h.sensors[id].co2;
  const [end,value] = readings[1];
  readings.push([end,value+5],[end,value]);
  const {a,period,snap,issues} = inspect(h);
  assert.equal(a.stats.co2.coverage,1);
  assert.equal(period.partial,1);
  assert.deepEqual(period.sparse,[]);
  assert.equal(period.devices.find(d=>d.key==="co2" && d.id===id).count,3);
  const mask = snap.membership.get(a.rows[1].t);
  assert.equal(mask.co2.split("|").includes(id),false);
  assert.equal(mask.temp.split("|").includes(id),true);
  const coverage = issues.filter(i=>i.key==="coverage");
  assert.equal(coverage.length,1);
  assert.equal(coverage[0].gaps,0);
  assert.deepEqual(coverage[0].affected,[id]);
  assert.equal(issues.some(i=>i.key==="data"),false);
});

test("native mean attribution conserves energy, includes true zeroes and excludes an incomplete group from every plug", () => {
  const h = history({start:monday-40*MINUTE});
  const missing = PLUG_IDS[1];
  h.sockets[missing].splice(1,1);
  h.sockets["WS523-99"] = [[h.stop,9000]];
  const {a,period,snap} = inspect(h);
  assert.deepEqual(a.rows.map(r=>r.watts),[180,null,180,180]);
  assert.deepEqual(snap.missingPlugs.get(a.rows[1].t),[missing]);
  assert.equal(period.plugs.length,4);
  close(a.kWh,0.18);
  close(a.offKWh,0.06);
  for (const item of period.plugs) {
    close(item.hours,1);
    close(item.offHours,1/3);
    close(item.kWh,PLUG_IDS.indexOf(item.id)*0.03);
    close(item.share,item.offKWh/a.offKWh);
  }
  for(const key of ["kWh","offKWh"]) close(period.plugs.reduce((s,x)=>s+x[key],0),a[key]);
  assert.equal(period.plugs.at(-1).share,0);
});

test("a required plug absent for the whole range and a failed PM lookup remain explicit unknowns", () => {
  const h = history();
  delete h.requiredSocketIds; // Native monitor provides completedThrough, no device list.
  const id = PLUG_IDS[3];
  delete h.sockets[id];
  delete h.sensors["AM308-01"].pm25;
  h.particleError = "timeout";
  const {a,snap,period,issues} = inspect(h);
  assert.equal(a.stats.watts.count,0);
  assert.equal(a.kWh,null);
  assert.equal(a.offCost,null);
  assert.deepEqual(period.plugs,[]);
  assert.deepEqual(period.lost,["pm25","watts"]);
  assert.equal(snap.missingPlugs.size,a.expected);
  assert.deepEqual(sourceAt(h,"watts",a.start),[]);
  assert.equal(issues.some(i=>["pm25","watts","meter"].includes(i.key)),false);
  const coverage = issues.find(i=>i.key==="coverage");
  assert.equal(coverage.error,"timeout");
  assert.deepEqual(coverage.affected.sort(),["AM308-01",id]);
});

test("72-minute last samples exclude mixed schedule windows and never accrue energy, cost or equipment hours", () => {
  // Window starts are 16:24, 17:36, 18:48, 20:00 local. The largest power
  // sample straddles the 18:00 boundary and cannot count as after hours.
  const h = history({sampled:true,start:monday+504*MINUTE,stepMinutes:72});
  for (const series of Object.values(h.sockets)) {
    series.forEach((pair,i)=>{ pair[1] = [25,2500,0,50][i]; });
  }
  h.sensors["AM308-01"].pm25.forEach((pair,i)=>{ pair[1]=[55,56,50,80][i]; });
  const {a,period,issues,snap} = inspect(h);
  assert.equal(a.sampled,true);
  assert.deepEqual(a.rows.map(r=>r.off),[false,false,true,true]);
  assert.deepEqual(a.rows.map(r=>r.crossesSchedule),[false,true,false,false]);
  for(const key of ["kWh","offKWh","offCost","offAhuHours"]) assert.equal(a[key],null);
  for(const key of ["powerHours","includedHours","offHours","offPowerHours"]) assert.equal(a[key],0);
  assert.deepEqual(period.plugs,[]);
  assert.ok(!issues.some(i=>i.key==="watts"));
  const meter = issues.find(i=>i.key==="meter");
  assert.deepEqual([meter.count,meter.mid,meter.max,meter.peak],[2,100,200,a.rows[3].t]);
  const pm = issues.find(i=>i.key==="pm25");
  assert.deepEqual(pm.runs.map(r=>r.count),[2,1]);
  assert.ok(pm.runs.every(r=>r.hours===0));
  assert.ok(a.rows.every(r=>r.hours===0 && r.offHours===0));
  assert.equal(period.profiles.pm25.days[0].above,3);
  assert.doesNotMatch(pm.evidence,/窗口均值/);
  assert.throws(()=>analyzeCSV(snap.text,{sampledStepMinutes:72,bridgeStepMinutes:20}));
  assert.throws(()=>analyzeCSV(snap.text,{sampledStepMinutes:12}));
  assert.equal(makeSnapshot({...h,aggregation:"mean"},roomSeries,false,h.stop),null);
});

test("20-minute screening ranks the longest, most recent run independently of absolute limit violations", () => {
  const h = history({sampled:true,count:5*72});
  const friday = 4*72;
  for (const series of Object.values(h.sensors)) {
    for (let i=1;i<=4;i++) series.temperature[friday+i][1] = 27;
  }
  for (let i=0;i<3;i++) h.sensors["AM308-01"].pm25[friday+i][1] = 40;
  for (let i=4;i<8;i++) h.sockets[PLUG_IDS[0]][friday+i][1] = 100;
  const {a,period,issues} = inspect(h);
  assert.deepEqual(period.runs.map(r=>[r.key,r.count]),[["watts",4],["temp",4],["pm25",3]]);
  assert.equal(issues.find(i=>i.key==="shift").run,period.runs[0]);
  assert.ok(!issues.some(i=>["pm25","coverage","watts"].includes(i.key)));
  assert.equal(a.kWh,null);
  assert.ok(a.rows.every(r=>r.hours===0 && r.offHours===0));
  assert.equal(period.profiles.watts.pairs,null);
});
