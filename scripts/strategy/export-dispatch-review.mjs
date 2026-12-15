// Generate a private local case. Never put the log, HTML or JSON in public/.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "vite";
import { replayObservations } from "./review-shadow-log.mjs";
import { linkedScenarios } from "../../web/src/twin/data/method-comparison.js";
import { robustDispatch } from "../../web/src/twin/data/robust-dispatch.js";

export function reviewCase(log){
  const trial=replayObservations(log).trials.at(-1);
  if(!trial)throw new Error("No complete observed issue");
  const get=(type,at,field="generatedAt")=>log.filter(p=>p.type===type && Date.parse(p[field])===Date.parse(at)
    && !p.demo&&!p.simulated&&p.source!=="demo"&&Number.isSafeInteger(p.received)&&p.received>=Date.parse(at)
    && p.received<=Date.parse(trial.readAt)).sort((a,b)=>a.received-b.received)[0];
  const rec=get("recommendation",trial.proposalAt);
  const fc=get("forecast",trial.forecastAt);
  const outdoor=get("outdoor-weather",trial.weatherAt,"receivedAt");
  if(!rec || !fc || !outdoor)throw new Error("Missing as-of packet");
  const cases={};
  for(const extraPeople of [0,2,4,6]) {
    const scenario=linkedScenarios({rec,fc,outdoor,now:Date.parse(trial.readAt),valid:true,fresh:true,
      system:"mixed",extraPeople,arrival:extraPeople?10:0});
    const rows={};
    for(const {method,holds,climate,path,projection} of scenario){
      rows[method]={method,holds,climate,path:path.map(({t,q,n,stressN,ppm,added,delaySeconds})=>({t,q,n,stressN,ppm,added,delaySeconds})),projection};
    }
    if (!rows.planned || Object.keys(rows).length!==4 || !rows.planned.climate.hasBand ||
        rows.planned.holds.includes("arrivalOutside"))throw new Error("Incomplete scenario");
    cases[extraPeople]=rows;
  }
  return {schema:"zb202.dispatch.v1",at:Date.parse(trial.proposalAt),readAt:trial.readAt,forecastAt:trial.forecastAt,
    weatherAt:trial.weatherAt,assumptions:rec.assumptions,cases};
}

async function exportCase(input,out) {
  if(!input || !out || !relative(process.cwd(),resolve(out)).startsWith(".."))
    throw new Error("Usage from repo root: node scripts/strategy/export-dispatch-review.mjs <private-log.ndjson> <../private-review.html>");
  const data=reviewCase(readFileSync(input,"utf8").split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line)));
  const serialized=JSON.stringify(data).replaceAll("<","\\u003c");
  const built=await build({configFile:false,logLevel:"error",publicDir:false,
    build:{write:false,lib:{entry:resolve("web/src/twin/ui/dispatch-archive.js"),formats:["iife"],name:"CaseReport"},
      cssCodeSplit:false,minify:true}});
  const {output}=Array.isArray(built)?built[0]:built;
  const js=output.find(a=>a.type==="chunk"&&a.isEntry).code;
  const css=output.filter(a=>a.fileName.endsWith(".css")).map(a=>a.source).join("\n");
  const tokens=readFileSync("web/src/twin/styles/tokens.css","utf8");
  const glass=readFileSync("web/src/twin/styles/frost.css","utf8").split(":root:not(")[0];
  const t=new Date(data.at+28800000).toISOString().slice(0,16).replace("T"," ");
  const a=data.assumptions, r=robustDispatch(data.cases[6].planned,a);
  const html=`<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>ZB202 · 新风调度复盘 · ${t}</title><style>${tokens}${glass}${css}
  :root{font-size:clamp(14px,1.25vw,17px)}
  body{font-family:var(--font-ui);color:var(--text);background:radial-gradient(ellipse at 85% 0,#dde5ee,transparent 62%),linear-gradient(140deg,#eff2f6,#f6f4f2);margin:0;padding:3.6vh 3vw;min-height:96vh}
  main{max-width:66rem;margin:auto}
  header,footer{padding:0 .5rem;color:var(--text-2);font-size:.9rem;line-height:1.7}
  h1{color:var(--text);margin:.3rem 0;font-size:clamp(1.5rem,4vw,2.05rem);letter-spacing:-.035em;line-height:1.38}
  .rd-panel{padding:clamp(.9rem,2vw,1.7rem);margin:1.2rem 0;border-radius:1.9rem;background:var(--frost-panel);box-shadow:var(--frost-hairline),0 22px 65px #2130400d}
  .rd-panel .rd-nav [aria-pressed=true]{background:white;box-shadow:var(--control-shadow);font-weight:650}
  footer b{color:var(--text)}
  </style><main><header><b>ZB202</b>　/　现场归档　 ·　${t} HKT
  <h1>同一份新风计划，房间容积会改变结论吗？</h1>
  选择原有四种方法之一，再点对照表里的曲线。可拖动时间轴逐分钟核对。增员为假设，数据来自当时的现场记录。</header>
  <section class="rd-panel"><div class="rd-nav"></div>
  <div class="rd-presets"><span>10 分钟后增员</span><div class="rd-switch">${[0,2,4,6].map(n=>`<button type="button" data-load="${n}">${n?"+"+n:"无"}</button>`).join("")}</div></div>
  <div data-rd-view></div></section><footer><b>复核范围</b>　起点 ${r.slots[0].ppm} ppm，室外假设 ${a.outdoorPpm} ppm，按 ${a.existingLps} L/s 定风量作冷耗参照。当前页面只读，不连接设备。容积为三个假设值，推演曲线不代表实测效果。</footer></main>
  <script>${js.replaceAll("</script","<\\/script")}</script>
  <script>CaseReport.mountOffline(${serialized},document.querySelector(".rd-panel"))</script></html>`;
  writeFileSync(out,html);
  mkdirSync(".cache",{recursive:true});
  writeFileSync(".cache/dispatch-review.json",serialized);
  console.log(t,"HKT",r.grid,resolve(out));
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)await exportCase(...process.argv.slice(2));
