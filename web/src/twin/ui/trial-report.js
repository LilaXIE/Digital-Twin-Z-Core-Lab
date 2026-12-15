// Self-contained operating review. A frozen simulation never becomes an
// instruction, a field log, or a verified saving when exported.
import { clockTime, htmlLang, pick } from "../i18n.js";

import { policyName, systemNote, holdReason, statusLine, energyBasis, mixedUse, coilNote } from "./policy-lab.js";
import { slices } from "./policy-steps.js";

const L = (zh, trad, en) => pick({zh,"zh-Hant":trad,en});
const e = text => String(text).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
const fmt = (n,d=1) => Number.isFinite(n) ? n.toFixed(d) : "—";
const stamp = t => new Date(t+28800000).toISOString().slice(0,16).replace("T"," ");
function delta(row) {
  if(row.mixed) return mixedUse(row.mixed);
  const v = row.electricDelta;
  if(!Number.isFinite(v)) return "—";
  return (Math.abs(v)<.0005 ? "" : v<0 ? "+" : "−") + fmt(Math.abs(v),3);
}
function table(headers,rows,selected=-1){
  return `<div class="wrap"><table><thead><tr>${headers.map(h=>`<th scope="col">${e(h)}</th>`).join("")}</tr></thead>
    <tbody>${rows.map((row,i)=>`<tr${i===selected?' class="selected"':""}>${row.map((c,j)=>j?`<td>${e(String(c))}</td>`:`<th scope="row">${e(String(c))}</th>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}
function plot(row, fixed, flow) {
  const start=row.path[0].t,stop=row.path.at(-1).t;
  const chosen=policyName(row.method);
  const limit=row.limitPpm;
  const traces=[];
  const add=(name,points,field,color,dash="")=>{
    const samples=points.map(p=>({t:p.t,v:p[field]}));
    if(samples.every(p=>Number.isFinite(p.v)))traces.push({name,samples,color,dash});
  };
  if(row.method!=="fixed")add(policyName("fixed"),fixed.path,flow?"q":"ppm","#8a959f","5 4");
  add(chosen,row.path,flow?"q":"ppm","#22547c");
  if(!flow)add(L("扰动","擾動","Stress"),row.path,"stress","#996837","3 3");
  const values=traces.flatMap(t=>t.samples.map(p=>p.v));
  if(!flow && Number.isFinite(limit)) values.push(limit);
  const lo=flow ? 0 : Math.min(...values), hi=Math.max(...values);
  const step=Math.max(1,Math.ceil((hi-lo)/20)*5);
  const min=Math.floor(lo/step)*step, max=Math.max(min+2*step,Math.ceil(hi/step)*step);
  const y=v=>+(145-114*(v-min)/(max-min)).toFixed(2);
  const x=t=>+(41+291*(t-start)/(stop-start)).toFixed(2);
  const labels=Array.from({length:1+Math.round((max-min)/step)},(_,i)=>{
    const value=min+step*i;
    return `<path d="M41 ${y(value)}H332" stroke="#e2e7ea"/><text x="35" y="${y(value)+3}" text-anchor="end">${value}</text>`;
  });
  const times=[0,.3333333,.6666667,1].map(f=>start+Math.round(f*(stop-start)/60000)*60000);
  // Use exact edges for truncated AHU periods and avoid duplicate minute labels.
  times[3]=stop;
  const ticks=[...new Set(times)].filter((t,i)=>i===0||t===stop||(x(t)-41>=52&&332-x(t)>=52));
  const unit=flow?"L/s":"ppm";
  const title=flow?L("新风量","鮮風量","Outdoor airflow"):L("室内 CO₂","室內 CO₂","Indoor CO₂");
  const ref=!flow&&Number.isFinite(limit)?`<path d="M41 ${y(limit)}H332" stroke="#5f6471" stroke-dasharray="2 3"/><text x="332" y="15" text-anchor="end">${L("限值","限制","Limit")} ${fmt(limit,0)}</text>`:"";
  return `<figure><figcaption>${e(title)} · ${unit}</figcaption>
    <svg viewBox="0 0 356 176" role="img" aria-label="${e(title)} (${unit})">
      <text x="41" y="15">${unit}</text>${labels.join("")}${ref}
      ${traces.map(r=>`<path fill="none" stroke="${r.color}" stroke-width="2" stroke-linejoin="round" stroke-dasharray="${r.dash||"none"}"
       d="${r.samples.map(({t,v},i)=>i===0?`M${x(t)} ${y(v)}`:flow?`H${x(t)}V${y(v)}`:`L${x(t)} ${y(v)}`).join("")}"/>`).join("")}
      ${ticks.map(t=>`<text x="${x(t)}" y="163" text-anchor="middle">${clockTime(t)}</text>`).join("")}
    </svg><div class="legend">${traces.map(r=>`<span><i style="border-top:2px ${r.dash?"dashed":"solid"} ${r.color}"></i>${e(r.name)}</span>`).join("")}</div></figure>`;
}

const css=`*{box-sizing:border-box}body{font:14px/1.52 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;margin:0;color:#1a2834;background:#f2f4f7;font-variant-numeric:tabular-nums}
main{width:min(944px,100%);margin:24px auto;padding:32px 4%;background:white;border-radius:28px}header{color:#475b69;display:flex;flex-wrap:wrap;justify-content:space-between;gap:.4em;font-size:.93em}
h1{font-size:1.8em;letter-spacing:-.02em;margin:.8em 0 .22em}h2,figcaption{font-weight:630;font-size:1.08em;margin:1em 0 .5em}p{margin:.5em 0;color:#465b6b}
aside{padding:10px 14px;background:#f3f5f7;border-left:3px solid #677785;border-radius:6px 14px 14px 6px;margin:1em 0}
.wrap{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:.94em}td,th{padding:.57em .55em;text-align:right;white-space:nowrap;border-bottom:1px solid #d6dee5}th{font-weight:580}th:first-child{text-align:left}thead{color:#4a5e70}.selected{background:#f1f4f7;font-weight:600}
.plots{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:22px}figure{margin:0}svg{display:block;width:100%}text{font-size:11px;fill:#435361}.legend{display:flex;gap:5px 15px;flex-wrap:wrap;font-size:.88em}i{display:inline-block;width:18px;vertical-align:middle;margin-right:5px}
footer{border-top:1px solid #d4dce4;margin-top:1em;padding-top:.6em;font-size:.9em}footer p,aside p{overflow-wrap:anywhere}
@media screen and (max-width:670px){main{padding:18px;margin:0}.plots{display:block}h1{font-size:1.5em}}
@page{size:A4;margin:12mm}@media print{body{font-size:10pt;background:white}main{margin:0;padding:0;width:100%}.wrap{overflow:visible}td,th{padding:.43em .24em;font-size:.94em}aside,figure,table,h2,footer{break-inside:avoid}h2{break-after:avoid}h1{margin-top:.45em}*{print-color-adjust:exact}}`;

export function trialReport({row,scenarios,fixed,demo=false}) {
  if(!row || scenarios?.length!==4 || !scenarios.includes(row) || fixed!==scenarios[0] || row.duration<=0) return null;
  const {climate:c,projection:p}=row;
  const windows=slices(row);
  const first=windows[0].start,last=windows.at(-1).end;
  const title=L("新风方案对照","鮮風方案對照","Ventilation trial");
  const name=policyName(row.method);
  const stress=L("扰动峰值","擾動峰值","Stress peak");
  const stop=L("核查项","核查項","Checks");
  const selected=scenarios.indexOf(row);
  const review=scenarios.map(r=>[policyName(r.method),fmt(r.first),fmt(r.volume),fmt(r.peak,0),fmt(r.stressPeak,0),delta(r),r.holds.length]);
  const byTime=windows.map(w=>[clockTime(w.start)+"–"+clockTime(w.end),fmt(w.n),fmt(w.q),fmt(w.ppm,0),fmt(w.stress,0),fmt(w.temp),fmt(w.rh)]);
  const rows=table([L("方案","方案","Policy"),L("首步","首步","First")+" L/s","m³","CO₂ ppm",stress+" ppm","Δ kWh",stop],review,selected);
  const slicesTable=table(["HKT",L("等效人数","等效人數","Eq. people"),"L/s","CO₂ ppm",L("扰动","擾動","Stress")+" ppm","°C","% RH"],byTime);
  const source=demo?L("演示数据","演示數據","Demo data"):L("现场输入","現場輸入","Site inputs");
  const warning=L("只读试算 · 未执行，未经电表核证","唯讀試算 · 未執行，未經電錶核證","Read-only simulation · no actuation or metered savings");
  const arrival=p.extraPeople?" +"+p.extraPeople+" · "+stamp(p.arrivalAt)+" HKT":L("无增员","無增員","No additions");
  const info=[];
  const grouped=new Map();
  for(const r of scenarios)for(const hold of r.holds){
    const msg=holdReason(hold,r);
    if(!grouped.has(msg))grouped.set(msg,[]);
    grouped.get(msg).push(policyName(r.method));
  }
  for(const [msg,policies] of grouped)info.push(`<p><b>${e(policies.length===4?L("全部","全部","All"):policies.join(" / "))}</b> · ${e(msg)}</p>`);
  const html=`<!doctype html><html lang="${htmlLang()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
    <title>ZB202 · ${title} · ${stamp(first)}</title><style>${css}</style></head><body><main>
    <header><b>ZB202　/　${source}</b><span>${warning}</span></header>
    <h1>${title} · ${e(name)}</h1>
    <p>${stamp(first)} – ${stamp(last)} HKT　·　${fmt(row.duration,1)} min　·　${arrival}</p>
    <aside><b>${e(statusLine(row))}</b><p>${e(systemNote(row))} ${row.mixed?e(coilNote(row.mixed)):""}</p></aside>
    ${rows}
    <p>${L("Δ 为方案减定风量的冷却用电估算，正值为多用。核查项列为待复核条件数。","Δ 為方案減定風量的冷卻用電估算，正值為多用。核查項為待覆核條件數。","Δ is policy minus fixed cooling electricity. Positive means higher use. Checks count unresolved conditions.")}</p>
    <div class="plots">${plot(row,fixed,false)}${plot(row,fixed,true)}</div>
    <h2>${name} · ${L("时段均值与期末环境","時段均值及期末環境","Period averages and end conditions")}</h2>
    ${slicesTable}<p>${L("人数和风量取时段均值。温湿度为共用背景预测，未模拟调风和增员后的热湿响应。","人數及風量取時段均值。溫濕度為共用背景預測，未模擬調風和增員後的熱濕反應。","People and airflow are interval means. Background temperature and humidity do not model the response to flow or added occupants.")}</p>
    ${info.length?"<h2>"+stop+"</h2>"+info.join(""):""}
    <footer><p>${e(energyBasis(row))} · ${L("送风假设","送風假設","Assumed supply")} ${fmt(c.supply?.temperatureC,0)} °C / ${fmt(c.supply?.humidityPct,0)}% RH</p>
    <p>PM₂.₅ ${fmt(c.pm25)} µg/m³ · ${L("参考带","參考帶","Reference")} ${c.band.map(v=>fmt(v)).join("–")} °C · ${c.hBand.map(v=>fmt(v,0)).join("–")}% RH · ${L("试算时刻","試算時刻","Reviewed")} ${stamp(p.reviewedAt)} HKT</p></footer>
    </main></body></html>`;
  return {html,filename:"ZB202-"+row.method+"-"+stamp(first).replaceAll(/[^0-9]/g,"")+".html"};
}

export function downloadTrial(view) {
  const result=trialReport(view);
  if(!result)return;
  const href=URL.createObjectURL(new Blob([result.html],{type:"text/html;charset=utf-8"}));
  const link=document.createElement("a");
  link.href=href;
  link.download=result.filename;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(href),30000);
}
