import { test } from "node:test";
import assert from "node:assert/strict";
import { activityReview, attestActivity, collectActivity, freezeActivity, readActivities, writeActivities } from "../web/src/twin/data/activity-records.js";

const minute=60000;
const time=m=>Date.UTC(2026,10,1,8)+minute*m;
const iso=m=>new Date(time(m)).toISOString();
const model={trainedAt:iso(-1000)};
const live={kind:"live",connection:{connected:true},recommendation:{generatedAt:iso(-10)}};
const p=(duration=60)=>({
  start:time(0),end:time(duration),people:8,initial:450,issue:time(-10),source:"restart",
  requestedMinutes:60,target:750,limit:800,peak:797,worst:831,uncertainty:.1,method:"fixed",
  flow:Array(duration).fill(90),a:{outdoorPpm:430,generationLpsPerPerson:.005}
});
const freeze=(d=60)=>freezeActivity(p(d),live,time(-1));
const packet=(list, when=60)=>({
  type:"forecast",model,generatedAt:iso(when),targets:{co2:{unit:"ppm",history:list.map(([m,v])=>({t:iso(m),v}))}}
});
const base=[[10,525],[20,699],[30,777],[40,850],[50,730],[60,690]];
const history=()=>({
  type:"room-history",start:time(-48*60+120),stop:time(120),completedThrough:time(120),stepMinutes:20,
  sensors:Object.fromEntries(["AM103-05","AM103-06","AM103-07","AM103-08","AM308-01"].map((id,i)=>
    [id,{co2:[0,20,40,60,80].map(m=>[time(m),500+m+i])}]))
});
const withPacket=forecast=>({...live,forecast});
const observe=(r,list=base)=>collectActivity(r,withPacket(packet(list)),time(61));

test("freeze records only allowlisted settings copied before arrival on the same fresh live issue",()=>{
  const input={...p(),calendar:"private",prompt:"secret"};
  input.a.token="private";
  const row=freezeActivity(input,live,time(-1));
  assert.equal(row.saved,time(-1));
  assert.doesNotMatch(JSON.stringify(row),/private|secret/);
  input.flow[0]=200; input.a.outdoorPpm=600;
  assert.equal(row.plan.flow[0],90);
  assert.equal(row.plan.a.outdoorPpm,430);
  for (const edit of [{kind:"demo"},{connection:{connected:false}},{replay:true},{recommendation:{generatedAt:iso(-4)}}])
    assert.equal(freezeActivity(input,{...live,...edit},time(-1)),null);
  for (const method of ["fixed","feedback","planned","hybrid","optimized"])
    assert.equal(freezeActivity({...p(),method},live,time(-1)).plan.method,method);
  for (const edit of [{method:"=unsafe"},{source:"forecast"},{source:"high"},{uncertainty:5},{flow:new Array(60)},{people:0},{end:time(65)}])
    assert.equal(freezeActivity({...p(),...edit},live,time(-1)),null);
  for (const m of [0,1,-11]) assert.equal(freezeActivity(p(),live,time(m)),null);
  const stale={...p(),issue:time(-28)};
  assert.equal(freezeActivity(stale,{...live,recommendation:{generatedAt:iso(-28)}},time(-1)),null);
  const f={...p(),forecast:time(-5),source:"forecast"};
  assert.ok(freezeActivity(f,withPacket(packet([],-5)),time(-1)));
  assert.equal(freezeActivity(f,withPacket({...packet([],-5),demo:true}),time(-1)),null);
});

test("no verification until the activity is over, demonstrated attendance and airflow are independent",()=>{
  const row=freeze();
  assert.equal(activityReview(row,time(-1)).state,"pending");
  assert.equal(activityReview(row,time(59)).state,"running");
  assert.equal(activityReview(row,time(60)).state,"missing");
  assert.equal(collectActivity(row,withPacket(packet(base,50)),time(59)),row);
  assert.equal(attestActivity(row,"attendance","yes",time(59)),row);
  const paired=observe(row);
  const report=activityReview(paired,time(61));
  assert.equal(report.state,"unchecked");
  assert.equal(report.deviation,null);
  assert.equal(report.actualMax,850);
  assert.equal(report.outside,2);
  assert.equal(report.minutes,60);
  const attendance=attestActivity(paired,"attendance","yes",time(61));
  assert.equal(activityReview(attendance,time(61)).state,"unchecked");
  assert.equal(activityReview(attestActivity(attendance,"air","no",time(62)),time(62)).matched,false);
  const checked=activityReview(attestActivity(attendance,"air","yes",time(62)),time(62));
  assert.equal(checked.state,"paired");
  assert.equal(checked.deviation.t,time(40));
  assert.equal(checked.deviation.delta,850-checked.points[3].high);
  assert.equal(collectActivity(paired,withPacket(packet([[20,999]])),time(62)),paired);
  assert.equal(paired.attendance,"unknown");
});

test("10-minute matched model means agree with a direct integral, including zero outdoor flow",()=>{
  for (const q of [0,90,128]) {
    const row=freezeActivity({...p(),flow:Array(60).fill(q)},live,time(-1));
    const review=activityReview(observe(row),time(61));
    for (const [i,pt] of review.points.entries()) {
      const expected=[190,235,280].map(v=>{
        const k=q*600/(v*1000);
        if (!q) return 450+40000*(i+.5)*600/(v*1000);
        const equilibrium=430+40000/q;
        return equilibrium+(450-equilibrium)*Math.exp(-k*i)*-Math.expm1(-k)/k;
      });
      assert.ok(Math.abs(pt.low-Math.min(...expected))<1e-7);
      assert.ok(Math.abs(pt.high-Math.max(...expected))<1e-7);
    }
  }
});

test("reject stale, future, simulated, predicted and replay data, clip 45-minute and contradictory windows",()=>{
  const row=freeze(45);
  const prediction=packet([]);
  prediction.targets.co2.points=prediction.targets.co2.track=packet(base).targets.co2.history;
  for (const fc of [prediction,{...packet(base),demo:true},packet(base,62),packet(base,30),packet(base,40),
    {...packet(base),type:"replay"},{...packet(base),model:null}])
    assert.equal(collectActivity(row,withPacket(fc),time(61)),row);
  for (const edit of [{kind:"demo"},{connection:{connected:false}},{replay:true}])
    assert.equal(collectActivity(row,{...withPacket(packet(base)),...edit},time(61)),row);
  const result=observe(row,[[-10,8888],[0,8888],...base,[50,9999],[20,501],[25,8888],[45,9999]]);
  const review=activityReview(result,time(61));
  assert.equal(review.state,"partial");
  assert.equal(review.actualMax,850);
  assert.equal(review.minutes,30);
  assert.deepEqual(review.points.map(pt=>pt.actual),[525,null,777,850]);
  assert.equal(activityReview(observe(result),time(61)).minutes,40);
});

test("room fallback uses only closed aligned mean bins with at least 3 sensors and never mixes sources",()=>{
  const row=freeze();
  const room=history();
  const apply=(packet,r=row)=>collectActivity(r,{...live,roomHistory:packet},time(121));
  for (const edit of [{type:"diagnostic-history"},{aggregation:"last"},{completedThrough:time(40)},
    {completedThrough:time(80)},{kind:"demo"},{error:"unavailable"},{stepMinutes:15},{completedThrough:time(140)}])
    assert.equal(apply({...room,...edit}),row);
  const complete=apply(room);
  assert.equal(complete.evidence.kind,"room");
  assert.deepEqual(complete.evidence.values,[522,542,562]);
  for (const id of ["AM103-05","AM103-06","AM103-07"]) room.sensors[id].co2.push([time(20),990]);
  const gap=apply(room);
  assert.deepEqual(gap.evidence.values,[null,542,562]);
  const partial=observe(row,base.slice(0,4));
  assert.equal(apply(room,partial),partial);
  assert.equal(apply(history(),partial).evidence.kind,"room");
});

test("local persistence validates immutable records and fails closed on broken or denied storage",()=>{
  const rows=[observe(freeze()),freezeActivity(p(30),live,time(-2))];
  const values=new Map();
  const db={getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};
  assert.equal(writeActivities(db,"site",rows),true);
  assert.deepEqual(readActivities(db,"site"),rows);
  assert.equal(writeActivities(db,"site",[rows[0],rows[0]]),false);
  assert.deepEqual(readActivities(db,"site"),rows);
  assert.deepEqual(readActivities(db,"other"),[]);
  db.setItem("site","{bad");
  assert.equal(readActivities(db,"site"),null);
  rows[0].evidence.values[1]=-5;
  db.setItem("site",JSON.stringify(rows));
  assert.equal(readActivities(db,"site"),null);
  assert.equal(writeActivities(db,"site",[]),true);
  assert.equal(db.getItem("site"),null);
  assert.equal(readActivities(null,"site"),null);
  assert.equal(writeActivities(null,"site",rows),false);
});
