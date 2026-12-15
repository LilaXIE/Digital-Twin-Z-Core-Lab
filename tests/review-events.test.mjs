import assert from "node:assert/strict";
import test from "node:test";
import { defaults } from "../web/src/review/findings.js";
import { profile } from "../web/src/review/period.js";
import { screenFor } from "../web/src/review/diagnostic-summary.js";

const step = 20 * 60000, day = 86400000;
const monday = Date.UTC(2026, 11, 7), saturday = monday + 5 * day;
const air = "AM103-05|AM103-06|AM103-07", other = "AM103-06|AM103-07|AM103-08";
const pm = "AM308-01", plugs = "WS523-01|WS523-02|WS523-03|WS523-04";
const repeat = (v, n = 18) => Array(n).fill(v);
const at = i => saturday + step * i;

// Rows are the starts of completed windows in Hong Kong wall-clock fields.
// null is a missing value, undefined omits the whole grid position.
function scan(values, { key="pm25", p=defaults, start=saturday, ids, sampled=true }={}) {
  const membership = new Map(), rows = [];
  const normal = key === "pm25" ? pm : key === "watts" ? plugs : air;
  for (const [i, v] of values.entries()) {
    if (v === undefined) continue;
    const t = start + i * step;
    rows.push({ t, [key]:v });
    membership.set(t, { [key]:ids ? ids(i) : normal });
  }
  const a = { start, end:start + values.length * step, stepMinutes:20, sampled, rows };
  return profile(a, key, p, membership).timeline;
}

test("a weekend-only change is visible without inventing a matching weekend, an exceedance or a fault", () => {
  const values = repeat(5, 504);
  const i = 5*72 + 18;
  values.fill(26, i, i+3);
  const t = scan(values,{start:monday});
  assert.deepEqual(t.weekend, {comparable:144, local:144, matched:0});
  assert.equal(t.matched,72);
  assert.equal(t.events.length,1);
  assert.equal(t.firstBaseline,null);
  assert.equal(t.firstCrossing,null);
  assert.equal(t.latest,t.firstChange);
  assert.equal(t.firstSustained,t.firstChange);
  const e = t.firstChange;
  assert.deepEqual([e.kind,e.start,e.confirmed,e.count,e.sign,e.ids],["change",at(18),at(20),3,1,pm]);
  assert.deepEqual([e.referenceStart,e.referenceEnd,e.n,e.center,e.mad,e.radius,e.limit],
    [saturday,at(18),18,5,0,15,20]);
  assert.deepEqual([e.before,e.beforeValue,e.startValue,e.delta],[at(17),5,26,21]);
  assert.deepEqual([e.status,e.recovered,e.recoveryConfirmed,e.recoveredValue],["recovered",at(21),at(22),5]);
});

test("a visible first observation above the line is left-censored, including a full day of high means", () => {
  const t = scan(repeat(50,71),{sampled:false});
  assert.equal(t.firstCrossing,null);
  assert.equal(t.firstChange,null);
  assert.equal(t.firstBaseline,null);
  assert.deepEqual([t.matched,t.comparable,t.local],[0,71,53]);
  assert.equal(t.firstSustained,t.latest);
  const e = t.latest;
  assert.deepEqual([e.kind,e.left,e.start,e.before,e.confirmed,e.count,e.last,e.status,e.recovered],
    ["level","window",saturday,null,at(2),71,at(70),"open",null]);
  assert.equal(e.peak,saturday); // ties keep the first observation
  assert.deepEqual([e.n,e.limit,e.delta],[0,35,15]);
  assert.ok(!("hours" in e));
});

test("crossing, confirmation and recovery have separate evidence with a strict configurable limit", () => {
  const p = {...defaults,pm25:50};
  const t = scan([50,70,61,75,50,44,60,30,77,80],{p});
  const [first, second, last] = t.events;
  assert.equal(t.firstCrossing,first);
  assert.equal(t.firstSustained,first);
  assert.equal(t.latest,last);
  assert.deepEqual([first.before,first.beforeValue,first.start,first.startValue,first.limit,first.left],
    [at(0),50,at(1),70,50,null]);
  assert.deepEqual([first.confirmed,first.confirmedValue,first.last,first.peakValue,first.delta],[at(3),75,at(3),75,25]);
  assert.deepEqual([first.recovered,first.recoveryConfirmed,first.recoveredValue,first.recoveryConfirmedValue],
    [at(4),at(5),50,44]);
  assert.deepEqual([second.status,second.reason,second.count,second.confirmed,second.recovered],
    ["interrupted","short",1,null,null]);
  assert.deepEqual([last.status,last.count,last.confirmed,last.lastValue],["open",2,null,80]);
  const tail = scan([15,70,70,70,35]).latest;
  assert.deepEqual([tail.status,tail.reason,tail.recovered],["interrupted","short",null]);
});

test("temperature and humidity keep separate upper and lower signals, including reversals and exact endpoints", () => {
  for (const [key,low,high] of [["temp",22,26],["rh",40,65]]) {
    const t = scan([high,low,low-1,low-3,low-1,high+1,high+2,high+2,low,high],{key});
    assert.equal(t.events.length,2);
    const [cold,hot] = t.events;
    assert.deepEqual([cold.sign,cold.start,cold.limit,cold.confirmed,cold.peak,cold.peakValue,cold.delta],
      [-1,at(2),low,at(4),at(3),low-3,-3]);
    assert.deepEqual([cold.status,cold.reason,cold.recovered],["interrupted","reversal",null]);
    assert.deepEqual([hot.sign,hot.limit,hot.delta,hot.peak,hot.recovered,hot.recoveryConfirmed],
      [1,high,2,at(6),at(8),at(9)]);
  }
});

test("the event and chart share every reference limit, and no wattage limit is invented", () => {
  const p = {...defaults,co2:850,pm25:42};
  for (const key of ["co2","pm25","temp","rh","watts"]) {
    const screen = screenFor(key,p), t = scan([1,2],{key,p});
    assert.equal(t.low,screen.low ?? null);
    assert.equal(t.high,screen.high ?? null);
  }
  const t = scan([...repeat(50),0,0,0],{key:"watts"});
  assert.equal(t.firstCrossing,null);
  assert.deepEqual([t.latest.kind,t.latest.sign,t.latest.delta,t.latest.peakValue,t.latest.limit],["change",-1,-50,0,25]);
  assert.ok(!("kWh" in t.latest));
});

test("null slots, skipped timestamps and edge gaps never certify an onset, a return or a contiguous run", () => {
  const t = scan([10,50,null,50,50,undefined,50,35,35]);
  assert.equal(t.comparable,7);
  assert.equal(t.firstSustained,null);
  assert.equal(t.firstCrossing,t.events[0]);
  assert.deepEqual(t.events.map(e=>[e.start,e.left,e.count,e.reason,e.recovered]),[
    [at(1),null,1,"gap",null],
    [at(3),"gap",2,"gap",null],
    [at(6),"gap",1,null,at(7)],
  ]);
  const sparse = scan([undefined,50,55,65,undefined]);
  assert.equal(sparse.firstCrossing,null);
  assert.deepEqual([sparse.latest.left,sparse.latest.status,sparse.latest.reason],["gap","interrupted","gap"]);
});

test("changed or duplicate instruments cannot create fake onsets or a recovery across cohorts", () => {
  const t = scan([500,...repeat(1200,7),510,510],{key:"co2",
    ids:i=>[air,air,other,other,other,"AM103-06|AM103-06|AM103-07","AM103-06|AM103-07",air,other,other][i]});
  assert.deepEqual(t.events.map(e=>[e.ids,e.count,e.left,e.status,e.reason]),[
    [air,1,null,"interrupted","devices"],
    [other,3,"devices","interrupted","devices"],
    [air,1,"devices","interrupted","devices"],
  ]);
  assert.equal(t.comparable,8);
  assert.equal(t.firstSustained.confirmed,at(4));
  assert.equal(t.firstCrossing.start,at(1));
  assert.ok(t.events.every(e=>e.recovered===null));
  assert.equal(scan(repeat(60,4),{ids:()=>"AM103-05"}).events.length,0);
  assert.equal(scan(repeat(100,24),{key:"watts",ids:()=>"WS523-01|WS523-02|WS523-03"}).comparable,0);
});

test("a gap or mask change invalidates the entire rolling reference, not just the point at the break", () => {
  for (const values of [
    [...repeat(5),null,27,27,27],
    [...repeat(5),undefined,27,27,27],
    [...repeat(5),27,null,27,27],
  ]) assert.equal(scan(values).firstChange,null);
  const t = scan([...repeat(450),...repeat(600)],{key:"co2",ids:i=>i<18 ? air : other});
  assert.equal(t.local,0);
  assert.equal(t.events.length,0);
});

test("a strict instrument floor and adaptive MAD suppress boundary ties and transient noise", () => {
  for (const [key,base,delta] of [["pm25",5,15],["co2",450,75],["temp",24,1],["rh",55,5],["watts",50,25]]) {
    assert.equal(scan([...repeat(base),...repeat(base+delta,3)],{key}).firstChange,null);
    assert.equal(scan([...repeat(base),base+delta+1,base+delta+1,base],{key}).firstChange,null);
    const e = scan([...repeat(base),...repeat(base+delta+1,3)],{key}).firstChange;
    assert.deepEqual([e.count,e.center,e.radius,e.peakValue],[3,base,delta,base+delta+1]);
  }
  const noisy = Array.from({length:18},(_,i)=>10*(i%3));
  const p = {...defaults,pm25:200};
  assert.equal(scan([...noisy,55,55,55],{p}).firstChange,null);
  const e = scan([...noisy,56,56,56],{p}).firstChange;
  assert.deepEqual([e.n,e.center,e.mad,e.radius,e.delta,e.limit],[18,10,10,45,46,55]);
});

test("a sustained change holds its original reference and a verified return produces no mirror event", () => {
  const t = scan([...repeat(5),...repeat(30,45),...repeat(5,40)]);
  assert.equal(t.events.length,1);
  assert.deepEqual([t.latest.center,t.latest.count,t.latest.recovered,t.latest.recoveryConfirmed],
    [5,45,at(63),at(64)]);
  // Two short excursions should not pay another full reference warm-up.
  const two = scan([...repeat(5),25,25,25,5,5,30,30,30]);
  assert.deepEqual(two.events.map(e=>[e.start,e.status]),[[at(18),"recovered"],[at(23),"open"]]);
});

test("binary64 residues cannot put an exact decimal tie above the local or same-time band", () => {
  const values = repeat(5.1,5*72);
  values.fill(20.1,-3);
  assert.ok(20.1-5.1>15);
  assert.deepEqual(scan(values,{start:monday}).events,[]);
  values.fill(20.100001,-3);
  const t = scan(values,{start:monday});
  assert.deepEqual(t.events.map(e=>e.kind),["change","baseline"]);
  assert.ok(t.events.every(e=>e.startValue>e.limit));
});

test("an earlier alert cannot be backdated or revised using observations that arrived later", () => {
  const values = [...repeat(5),30,29,28];
  const pending = scan(values.slice(0,-1));
  assert.equal(pending.firstChange,null);
  const frozen = scan(values).firstChange;
  const later = scan([...values,150,250,350,5,5]).firstChange;
  for (const field of ["start","confirmed","center","radius","n","mad","referenceStart","referenceEnd"]) {
    assert.equal(later[field],frozen[field],field);
  }
  assert.equal(later.peakValue,350);
  assert.equal(frozen.peakValue,30);
  assert.equal(frozen.status,"open");
});
