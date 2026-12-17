import test from "node:test";
import assert from "node:assert/strict";
import { readCases, saveCase, latest, matchCase, hkDate } from "../web/src/review/cases.js";
import { caseDraft, comparisonRecord, handoverText, unsavedText } from "../web/src/twin/ui/assistant-case-proof.js";
import { openCaseCount } from "../web/src/twin/ui/assistant-case-store.js";

const now=Date.parse("2026-12-15T07:40:31Z");
const start=Date.parse("2026-12-13T00:40:00Z");
const step=1200000;
const L=(s,t,e)=>e;
const seed={key:"pm25",at:now,reading:{at:now-1000,value:617},action:"Compare particle readings",
  event:{kind:"level",limit:35,status:"open",start,confirmed:start+2*step,step:20,first:[38,38,39],
  origin:[{id:"AM308-01",value:38}]}};
function book(){
  const values=new Map();
  return {getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v)};
}
const initial={status:"open",owner:"shift A",action:seed.action,note:"",due:hkDate(now,1)};
const copy={describe:()=>"Peak",label:order=>order.title,status:s=>s};

test("investigation and diagnostic follow-ups share one local queue and identical initial evidence",()=>{
  const storage=book();
  const {order}=caseDraft(seed,L);
  const {item}=saveCase(order,initial,{storage,now});
  assert.equal(openCaseCount(storage),1);
  assert.equal(readCases("demo",storage).items.length,0);
  const diagnostic={...order,base:{...order.base,start:start-step}};
  assert.equal(matchCase(readCases("site",storage).items,diagnostic).id,item.id);
  const newer={...seed,at:now+300000,reading:{at:now+100000,value:12},
    event:{...seed.event,status:"recovered",recovery:start+6*step}};
  const recovered=caseDraft(newer,L).order;
  assert.match(recovered.base.detail,/Return to this band confirmed/);
  assert.equal(saveCase(recovered,initial,{storage,now:now+300000}).error,"duplicate");
  assert.equal(openCaseCount(storage),1);
  const done=saveCase(item,{...initial,status:"closed",note:"Independent inspection completed"},{storage,now:now+400000}).item;
  assert.equal(openCaseCount(storage),0);
  assert.equal(matchCase([done],recovered).id,item.id);
  assert.match(done.base.detail,/No confirmed recovery/);
  const reopened=saveCase(done,initial,{storage,now:now+500000}).item;
  assert.equal(openCaseCount(storage),1);
  assert.equal(latest(reopened).status,"open");
  assert.deepEqual(reopened.base,item.base);
  assert.equal(reopened.events.length,3);
  const out=handoverText(reopened,copy,L);
  assert.match(out,/2026-12-13 00:40/);
  assert.match(out,/AM308-01 38 µg\/m³/);
  assert.match(out,/2026-12-15 15:40:30 HKT/);
  assert.match(out,/Work order progress and sensor recovery are tracked separately/);
  assert.ok(out.indexOf("#1 ·")<out.indexOf("#2 ·")&&out.indexOf("#2 ·")<out.indexOf("#3 ·"));
});

test("missing history remains a point; malformed, future or inconsistent sensor evidence is not promoted",()=>{
  const point=caseDraft({...seed,event:null},L).order;
  assert.equal(point.base.method,"points");
  assert.equal(point.base.measure,null);
  assert.match(point.base.detail,/No confirmed event onset/);
  assert.equal(caseDraft({...seed,reading:null,event:null},L),null);
  assert.equal(caseDraft({...seed,reading:{at:now+1,value:42},event:null},L),null);
  for(const patch of [{first:[42,43,44]},{first:[38,35,34]},{step:72},{origin:[null]},
    {origin:[{id:"AM103-07",value:38}]},{start:start+60000},{confirmed:start+step},{status:"recovered"},{limit:NaN}]){
    assert.equal(caseDraft({...seed,event:{...seed.event,...patch}},L),null);
  }
  assert.equal(caseDraft({...seed,key:"__proto__"},L),null);
  const group=caseDraft({...seed,key:"co2",reading:null,event:{...seed.event,first:[1100,1120,1113],limit:1000,
    origin:[{id:"AM308-01",value:1120},{id:"AM103-05",value:1090},{id:"AM103-07",value:1100}]}},L);
  assert.deepEqual(group.order.base.sensors,["AM103-05","AM103-07","AM308-01"]);
  assert.equal(group.order.base.measure.value,1120);
});

test("manual checks keep the independent reference, direction, HKT wall clock and required field note",()=>{
  const record={device:"reference 101",local:"617",reference:"611.5",at:"2026-12-15T15:40",note:"Both instruments checked"};
  const {note}=comparisonRecord("pm25",record,L,now);
  assert.match(note,/2026-12-15 15:40 HKT/);
  assert.match(note,/Site minus reference \+5.5 µg\/m³/);
  assert.match(note,/Both instruments checked/);
  assert.equal(comparisonRecord("pm25",{note:"No optional values"},L).note,"No optional values");
  for(const patch of [{device:""},{note:" "},{local:"abc"},{reference:""},{reference:"-2"},
    {at:"2026-02-29T05:12"},{at:"2026-12-15T15:41"},{at:"2026-12-15T07:40Z"}])
    assert.ok(comparisonRecord("pm25",{...record,...patch},L,now).error);
  assert.equal(comparisonRecord("rh",record,L,now).error,"value");
  assert.match(comparisonRecord("rh",{...record,local:"55",reference:"57"},L,now).note,/-2 pp/);
  assert.match(comparisonRecord("temp",{...record,local:"25",reference:"24.9"},L,now).note,/\+0.1 °C/);
});

test("storage denial or invalid records leave a visibly unavailable count and preserve existing data",()=>{
  const {order}=caseDraft(seed,L);
  for(const raw of ["broken","{}","[{}]","[null]"]){
    const storage={getItem:()=>raw,setItem:()=>assert.fail()};
    assert.equal(openCaseCount(storage),null);
    assert.equal(saveCase(order,initial,{storage,now}).error,"corrupt");
  }
  assert.equal(openCaseCount({getItem(){throw new Error("denied")}}),null);
  assert.equal(saveCase(order,initial,{storage:{getItem:()=>null,setItem(){throw new Error("full")}},now}).error,"write");
  const draft=unsavedText(order,{...initial,note:"Local evidence"},copy,L);
  assert.match(draft,/Unsaved draft/);
  assert.match(draft,/Local evidence/);
  assert.match(draft,/AM308-01/);
});
