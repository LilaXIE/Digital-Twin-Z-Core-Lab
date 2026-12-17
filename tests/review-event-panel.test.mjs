import test from "node:test";
import assert from "node:assert/strict";
import {defaults} from "../web/src/review/findings.js";
import {profile} from "../web/src/review/period.js";
import {eventQuestion,localPlan,requestedTrial} from "../web/src/shared/assistant-intent.js";
import {setLang} from "../web/src/twin/i18n.js";
import {summarizeEvents} from "../web/src/twin/ui/assistant-events.js";

globalThis.window={location:{search:""},matchMedia:()=>({addEventListener(){}})};
const {eventPanel,eventAt,focusEvent,toggleEventDetails}=await import("../web/src/twin/ui/themes/diagnostic-events.js");
const L=s=>s;
const start=Date.UTC(2026,11,12),step=1200000;
function timeline(values,sampled=true){
  const ids=new Map();
  const a={start,end:start+step*values.length,stepMinutes:20,sampled,rows:values.map((pm25,i)=>{
    const t=start+i*step;
    ids.set(t,{pm25:"AM308-01"});
    return {t,pm25};
  })};
  return profile(a,"pm25",defaults,ids).timeline;
}
test("first confirmed shift, crossing and recovery link to the same window as the original plot",()=>{
  setLang("zh");
  const t=timeline([...Array(21).fill(5),24,25,26,6,7,8,9,40,41,42,43,44]);
  const answer=summarizeEvents({timeline:t,days:7});
  assert.equal(answer.actions[0].at,start+21*step);
  assert.equal(answer.actions[0].signal,"change");
  assert.match(answer.text,/12\/12 07:00/);
  assert.match(answer.text,/12\/12 09:20/);
  assert.match(answer.text,/AM308-01.*独立复测/);
  assert.equal(eventAt(t).start,answer.actions[0].at);
  const html=eventPanel(t,L);
  assert.ok(html.includes('data-at="'+(start+23*step)+'"'));
  assert.ok(html.includes("<small>不足</small>"));
  assert.match(html,/周末同刻样本不足/);
  const level=t.firstCrossing;
  assert.equal(focusEvent(t,t.events.indexOf(level)),level.start);
  assert.equal(eventAt(t),level);
  toggleEventDetails(t,true);
  assert.match(eventPanel(t,L),/data-event-details open/);
  assert.equal(focusEvent(t,900),null);
  assert.equal(eventAt(t),level);
});
test("an already elevated first window has no invented start and no unsupported time-slot comparison",()=>{
  setLang("zh");
  const t=timeline(Array(30).fill(401),false);
  assert.ok(!eventPanel(t,L).includes("同刻偏离"));
  assert.match(summarizeEvents({timeline:t,days:7}).text,/起点未知/);
  const other=timeline(Array(30).fill(5));
  assert.equal(eventAt(other),null);
  assert.match(eventPanel(other,L),/未发现/);
});
test("history shortcuts are metric-specific and do not misinterpret unsupported scopes",()=>{
  for(const [q,metric,days] of [
    ["近七天 PM₂.₅ 何时异常？","pm25",7],["近三十日濕度什麼時候出現變化","rh",30],
    ["When did CO₂ change over the last 30 days?","co2",30],
    ["温度异常吗","temp",7],["过去7天插座功率什么时候变化","watts",7]
  ])assert.deepEqual(eventQuestion(q),{mode:"events",metric,days},q);
  for(const q of ["昨天天气异常吗","PM₂.₅ 近3天有变化吗","AM103-05 温度什么时候开始变化","预测 CO₂ 有什么变化","7 天 CO₂ 和湿度的变化","近期 PM10 异常吗","上周室温变化","what changed in my power forecast?"])
    assert.equal(eventQuestion(q),null,q);
  for(const q of ["减风一定省电吗？","減風一定省電嗎？","Does less airflow always save energy?","混风条件有什么影响？"])assert.equal(localPlan(q)?.mode,"coil",q);
  assert.equal(requestedTrial("用独立新风试算").system,"dedicated");
  assert.equal(requestedTrial("用 ZB202 混风试算").system,"mixed");
});
