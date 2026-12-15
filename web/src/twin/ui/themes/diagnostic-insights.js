import { $, icon, escapeHtml as esc } from "../dom.js";
import { date, stamp, clock, fmt, pct, metrics } from "../../../review/findings.js";
import { weekPairs, MIN_PAIRS } from "../../../review/period.js";
import { readingText } from "../../../review/diagnostic-summary.js";
import "../../styles/diagnostic-insights.css";

const dayMs=86400000;
const glyph=name=>icon("ph-"+name);
const signed=n=>n==null?"—":(n>0?"+":"")+fmt(n,2);
const units=k=>metrics[k][1];
const deltaUnits=(k,L)=>k==="rh"?L("个百分点","個百分點","pp"):units(k);
const shortDate=t=>date(t).slice(5).replace("-","/");
const span=(a,b)=>stamp(a)+" – "+stamp(b);
const nameFor=(k,L)=>k==="watts"?L("插座功率","插座功率","Plug power"):k==="temp"?L("温度","溫度","Temperature"):k==="rh"?L("湿度","濕度","Humidity"):metrics[k][0];
const shortName=(k,L)=>k==="watts"?L("功率","功率","Power"):k==="temp"?L("温度","溫度","Temp."):k==="rh"?L("湿度","濕度","RH"):metrics[k][0];

export function rangeInsights(ctx,k,L){
  if(!ctx.sampled)return "";
  const {days,runs}=ctx.period.profiles[k];
  const week=ctx.days===7;
  const daily=L("逐日分布","逐日分佈","Daily pattern");
  const median=L("逐日中位数","逐日中位數","Daily medians");
  const label=nameFor(k,L);
  const stat=ctx.a.stats[k];
  const base=stat.min===stat.max ? Math.min(0,stat.min) : stat.min;
  const ceiling=stat.min===stat.max ? Math.max(0,stat.max) : stat.max;
  const scale=base===ceiling ? L("无波动","無波動","Flat") : `${fmt(base)}–${fmt(ceiling)} ${units(k)}`;
  const bars = !week ? "" : `<div class="di-week">
    <div class="dg-line"><b>${label} · ${median} (${units(k)})</b>
      <small>${L("选择日期展开","選擇日期展開","Select a date")}</small>
    </div>
    <div class="di-week-days" style="--days:${days.length}">${days.map(d=>{
      const amount=d.count ? (d.median-base)/(ceiling-base||1) : 0;
      const value=readingText(k,d.median).replaceAll(",","");
      const id=d.id.slice(5).replace("-","/");
      const detail=`${d.id} · ${label} ${fmt(d.median,2)} ${units(k)} · ${d.count}/${d.expected} ${L("有效","有效","valid")}`;
      return `<button type="button" data-date="${d.id}" title="${detail}" aria-label="${detail}">
        <b>${value}</b><span class="${d.count?"":"missing"}"><i style="height:${(100*amount).toFixed(1)}%"></i></span>
        <time>${id}</time></button>`;
    }).join("")}</div>
    <small>${L("纵轴","縱軸","Scale")} ${scale}${days.length>ctx.days && !["co2","pm25"].includes(k)?" · "+L("首尾不足一天。","首尾不足一天。","First and last dates are partial."):""}</small>
  </div>`;
  return `${bars}<div class="di-shortcuts">
    <button type="button" class="di-short" data-study="map">${glyph("calendar-dots")}<span>${daily}</span>${glyph("caret-right")}</button>
    <button type="button" class="di-short" data-study="shifts">${glyph("pulse")}
      <span>${L("偏离筛查","偏離篩查","Shifts")}</span><b>${runs.length}</b>${glyph("caret-right")}</button>
  </div>`;
}

export function baselineHint(ctx,key,t,L){
  if(!ctx.sampled)return "";
  const point=ctx.period.profiles[key]?.ref.get(t);
  if(!point)return "";
  const changed=Math.abs(point.gap)>point.radius;
  return `<div class="di-base"><span>${L("此前同时段中位数","此前同時段中位數","Prior time-slot median")} ${fmt(point.center,2)} · n=${point.n}</span>
    <b class="${changed?"dg-warn":""}">${signed(point.gap)} ${deltaUnits(key,L)}</b></div>`;
}

export function plugBreakdown(ctx,L,anchors){
  const items=ctx?.period?.plugs;
  if(!items?.length || !(ctx.a.offKWh>0))return "";
  return `<div class="di-plugs"><div class="dg-line"><span>${L("排程外用电占比","排程外用電佔比","Share of after-hours energy")}</span>
    <small>${fmt(ctx.a.offPowerHours,2)} h · ${items.length} ${L("个插座","個插座","plugs")}</small></div>
    ${items.map(item=>`<button type="button" data-plug="${esc(item.id)}" data-peak="${item.peak?.t || ""}" title="${L("回看该插座排程外最高功率","回看該插座排程外最高功率","Show off-hours power peak")}">
      <span>${glyph(anchors?.has(item.id)?"crosshair":"plug")} ${esc(item.id)}</span>
      <span class="di-track"><i style="width:${Math.min(100,(item.share||0)*100).toFixed(2)}%"></i></span>
      <span>${fmt(item.kWh!=null?item.offKWh:null,3)} kWh</span>
      <b>${fmt(item.share*100,1)}%</b></button>`).join("")}
    <small>${L("点击查看排程外峰值。只比较相同设备均有读数的窗口。","點擊查看排程外峰值。只比較相同設備均有讀數的窗口。","Select a plug for its after-hours peak. Only complete groups are compared.")}</small></div>`;
}

export function openStudy(mode,{ctx,key,L,show,jump,membership}){
  const {a,period,p}=ctx;
  const keys=Object.keys(period.profiles);
  let focus=key, end=a.end;
  const d=show(L("运行规律","運行規律","Operating patterns"),'<div class="di-study"></div>');
  d.classList.add("di-dialog");
  const box=$(".di-study",d);
  const selector=()=>`<div class="dg-tabs" style="--cols:${keys.length}">${keys.map(k=>`<button type="button" data-key="${k}" aria-label="${nameFor(k,L)}" aria-pressed="${k===focus}">${shortName(k,L)}</button>`).join("")}</div>`;
  const sampleNote=L("每个窗口取各设备末次读数。时间按香港本地窗口起点标注。","每個窗口取各設備末次讀數。時間按香港本地窗口起點標註。","Last reading per device in each window. Labels are window starts in Hong Kong time.");
  function mapHtml(){
    const profile=period.profiles[focus], stat=a.stats[focus];
    const step=a.stepMinutes*60000;
    const columns=dayMs/step;
    const offset=((a.start%step)+step)%step;
    const lookup=new Map(a.rows.map(r=>[r.t,r]));
    const limit=["co2","pm25"].includes(focus)?p[focus]:null;
    const periods=profile.days.map(({id,peak,count,expected})=>{
      const base=Date.parse(id+"T00:00:00Z")+offset;
      const cells=Array.from({length:columns},(_,i)=>{
        const t=base+i*step, row=lookup.get(t);
        if(!row)return '<i class="di-out"></i>';
        const v=row[focus];
        const caption=stamp(t)+" · "+(Number.isFinite(v)?readingText(focus,v)+" "+units(focus):L("缺测","缺測","Missing"));
        const intensity=Number.isFinite(v)?15+(v-stat.min)/(stat.max-stat.min||1)*83:0;
        const cls=v==null?"missing":limit!=null&&v>limit?"over":"";
        return `<button type="button" data-t="${t}" data-tip="${esc(caption)}" aria-label="${esc(caption)}" tabindex="${t===a.start?"0":"-1"}" class="${cls}" style="--amount:${intensity.toFixed(1)}%"></button>`;
      }).join("");
      return `<div class="di-date"><button class="di-day" ${peak?`data-t="${peak.t}"`:"disabled"} aria-label="${id} · ${L("峰值","峰值","Peak")} ${fmt(peak?.value,2)}">${id.slice(5).replace("-","/")}</button>
        <div class="di-cells">${cells}</div><small>${count}/${expected}</small></div>`;
    });
    return `${selector()}
      <div class="dg-line"><span>${fmt(stat.min,2)} <i class="di-grad"></i> ${fmt(stat.max,2)} ${units(focus)}</span>
        <small>${limit!=null?glyph("dot-outline")+" "+L("顶端实线表示高于","頂端實線表示高於","Top bar above")+" "+fmt(limit):""} · ${L("斜纹缺测","斜紋缺測","Hatched gaps")}</small></div>
      <p>${L("点色块展开当天走势，点日期定位当日峰值。","點色塊展開當天走勢，點日期定位當日峰值。","Select a cell to inspect the day, or a date for its peak.")}</p>
      <div class="di-map" style="--slots:${columns}">
        <div class="di-date di-head"><small>HKT</small><div>${[0,1,2,3].map(i=>`<span>${clock(i*6*3600000+offset)}</span>`).join("")}</div><small>${L("有效","有效","Valid")}</small></div>
        ${periods.join("")}</div>
      <div class="di-footer"><b data-tiptext>${nameFor(focus,L)} · ${profile.validDays} ${L("个有值日","個有值日","dates with samples")}</b><p>${sampleNote}</p></div>`;
  }
  function pairsHtml(){
    const all=keys.map(k=>weekPairs(a,k,membership,end));
    if(!all[0])return `<p>${L("切换到 30 天，比较相邻两周。","切換到 30 天，比較相鄰兩週。","Switch to 30 days to compare adjacent weeks.")}</p>`;
    const {start,split}=all[0];
    const current=all.find(r=>r.key===focus), biggest=current?.largest;
    const options=[];
    for(let e=a.end;e>=a.start+14*dayMs;e-=dayMs)
      options.push(`<option value="${e}" ${e===end?"selected":""}>${stamp(e)} HKT</option>`);
    return `<div class="dg-line di-period"><label for="di-end">${L("对照截止","對照截止","Period ending")}</label><select id="di-end">${options.join("")}</select></div>
      <p>${L("前七天","前七天","Earlier")}　${span(start,split)}<br>${L("后七天","後七天","Later")}　${span(split,end)}</p>
      <div class="di-compare">
        <div><span>${L("指标","指標","Metric")}</span><span>${L("前期","前期","Before")}</span><span>${L("后期","後期","After")}</span><span>${L("配对差","配對差","Paired Δ")}</span><span>${L("配对率","配對率","Pairs")}</span></div>
        ${all.map(r=>`<button type="button" data-key="${r.key}" aria-pressed="${r.key===focus}"><span>${nameFor(r.key,L)} <small>${units(r.key)}</small></span><span>${fmt(r.before,2)}</span><span>${fmt(r.now,2)}</span><b>${signed(r.delta)}${r.key==="rh"?" pp":""}</b><span>${pct(r.count/r.total)}</span></button>`).join("")}
      </div>
      <p>${L("只匹配相隔 7 天、同一时段且参与测点完全相同的样本。前后两列分别为中位数，配对差为逐对计算后取中位数。","只匹配相隔 7 天、同一時段且參與測點完全相同的樣本。前後兩欄分別為中位數，配對差為逐對計算後取中位數。","Only readings seven days apart with identical contributing devices are paired. Columns are separate medians. Paired Δ is the median of the differences.")}</p>
      <div class="di-callout"><b>${nameFor(focus,L)} · ${current.count}/${current.total} ${L("有效配对","有效配對","matched pairs")}</b>
        ${biggest?`<p>${L("最大单次变化","最大單次變化","Largest paired change")} · ${signed(biggest.diff)} ${deltaUnits(focus,L)}</p>
        <div class="dg-line"><button class="dg-link" data-t="${biggest.prev}">${glyph("crosshair")}${stamp(biggest.prev)} · ${fmt(biggest.before,2)}</button>
        ${glyph("arrow-right")}<button class="dg-link" data-t="${biggest.t}">${glyph("crosshair")}${stamp(biggest.t)} · ${fmt(biggest.now,2)}</button></div>`:
        `<p>${L("配对率不足","配對率不足","Coverage below")} ${pct(MIN_PAIRS)} · ${L("暂不比较","暫不比較","comparison withheld")}</p>`}</div>
      <p>${sampleNote} ${L("未控制人数、天气与业务变化，不能用于证明节能或因果。","未控制人數、天氣與業務變化，不能用於證明節能或因果。","Occupancy, weather and workload are uncontrolled. Changes do not establish savings or causality.")}</p>`;
  }
  function shiftsHtml(){
    const prof=period.profiles[focus];
    return `${selector()}
      <div class="dg-line"><h3>${L("相似时段偏离","相似時段偏離","Departures from recent patterns")}</h3><span>${prof.runs.length} ${L("组","組","runs")}</span></div>
      <p>${L("每次只用当时之前的数据，按相同设备、同一时刻、工作日或周末分组。至少 4 个可比样本才计算基线。","每次只用當時之前的資料，按相同設備、同一時刻、工作日或週末分組。至少 4 個可比樣本才計算基線。","Only prior samples from the same sensors, clock slot and weekday/weekend group are used. At least 4 observations are required.")}</p>
      <div class="di-callout"><b>${L("有基线的样本","有基線的樣本","Samples with a reference")}　${prof.ref.size}/${a.stats[focus].count}</b>
      <p>${L("连续 3 个或以上同方向偏离，且每次与此前中位数的差值均大于以下两者中较大的一个。","連續 3 個或以上同方向偏離，且每次與此前中位數的差值均大於以下兩者中較大的一個。","At least 3 consecutive deviations in the same direction from the prior median, each exceeding the greater of both thresholds.")}</p>
      <b>max(3 × MAD, ${prof.floor} ${deltaUnits(focus,L)})</b><small> · MAD = ${L("绝对偏差中位数","絕對偏差中位數","median absolute deviation")}</small></div>
      ${prof.runs.length?prof.runs.map(r=>{
        const point=prof.ref.get(r.peak);
        return `<button class="di-run" data-t="${r.peak}"><span><b>${shortDate(r.start)} ${clock(r.start)} – ${stamp(r.end)}</b>
          <small>${r.count} ${L("个样本","個樣本","samples")} · ${L("最大偏离时基线","最大偏離時基線","Baseline at peak")} ${fmt(point.center,2)} · n=${point.n}</small></span>
          <span>${signed(r.delta)} ${deltaUnits(focus,L)} ${glyph("crosshair")}</span></button>`;
      }).join(""):`<p>${prof.ref.size ? L("有基线的窗口未出现连续偏离。","有基線的窗口未出現連續偏離。","No sustained deviations among eligible windows.") : L("可比历史不足，暂不判断。","可比歷史不足，暫不判斷。","Insufficient comparable history.")}</p>`}
      <p>${L("探索性筛查。读数长期偏高时，基线也可能偏高，请同时查看固定筛查线。","探索性篩查。讀數長期偏高時，基線也可能偏高，請同時查看固定篩查線。","Exploratory screening. A persistently elevated signal can also raise its reference. Check absolute thresholds too.")}</p>`;
  }
  function render(){
    const sections=[["map",L("逐日分布","逐日分佈","Daily pattern")],["shifts",L("偏离筛查","偏離篩查","Shifts")]];
    if(ctx.days===30)sections.push(["pairs",L("周对照","週對照","Week comparison")]);
    box.innerHTML=`<div class="dg-tabs di-tabs" style="--cols:${sections.length}">${sections.map(([id,label])=>`<button type="button" data-mode="${id}" aria-pressed="${mode===id}">${label}</button>`).join("")}</div>
      <div class="di-content">${mode==="map"?mapHtml():mode==="pairs"?pairsHtml():shiftsHtml()}</div>`;
  }
  box.addEventListener("click",e=>{
    const btn=e.target.closest("button");
    if(!btn)return;
    const {t,key,mode:next}=btn.dataset;
    if(t){d.close();jump(focus,Number(t),mode==="map");return;}
    if(key)focus=key;
    if(next)mode=next;
    render();
    $(key?`[data-key="${focus}"]`:`[data-mode="${mode}"]`,box)?.focus({preventScroll:true});
  });
  box.addEventListener("change",e=>{
    if(e.target.id!=="di-end")return;
    end=Number(e.target.value);render();
    $("#di-end",box)?.focus({preventScroll:true});
  });
  const describe=e=>{
    if(e.target.dataset.tip)$("[data-tiptext]",box).textContent=e.target.dataset.tip;
  };
  box.addEventListener("pointerover",describe);
  box.addEventListener("focusin",describe);
  // One tab stop for hundreds of samples. Vertical arrows keep the time of
  // day, horizontal arrows step by one window including missing readings.
  box.addEventListener("keydown",e=>{
    if(!e.target.dataset.tip)return;
    const t=Number(e.target.dataset.t), step=a.stepMinutes*60000;
    const next={ArrowUp:t-dayMs,ArrowDown:t+dayMs,ArrowLeft:t-step,ArrowRight:t+step,Home:a.start,End:a.rows.at(-1).t}[e.key];
    if(!Number.isFinite(next))return;
    e.preventDefault();
    e.stopPropagation();
    const cell=$(`[data-tip][data-t="${next}"]`,box);
    if(!cell)return;
    e.target.tabIndex=-1;
    cell.tabIndex=0;
    cell.focus();
  });
  render();
}
