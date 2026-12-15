// Observational comparisons for ZB202. Input timestamps are already in HK
// wall-clock fields. Durations and energy never come from the sampled history.
import { metrics, fmt, date, clock, stamp, findIssues } from "./findings.js";
import { SITE } from "../twin/config/site.js";
import { sourceAt } from "../shared/review-snapshot.js";
import { localizeIssue } from "./issue-i18n.js";

const DAY = 86400000;
export const MIN_PAIRS = 0.8;
export const REVIEW_KEYS = ["co2","pm25","temp","rh","watts"];
// Instrument-scale floors for exploratory screening. These are editable
// product settings in code, not compliance criteria or calibrated tolerances.
const floors = { co2:75, pm25:15, temp:1, rh:5, watts:25 };
export function median(values){
  if (!values.length) return null;
  const sorted = values.slice().sort((a,b)=>a-b);
  const i = Math.floor(sorted.length/2);
  return sorted.length%2 ? sorted[i] : (sorted[i-1]+sorted[i])/2;
}
const dayType = ms => [0,6].includes(new Date(ms).getUTCDay()) ? "weekend" : "weekday";
const normalKey = (key,ids) => {
  const members=(ids||"").split("|").filter(Boolean);
  if (key==="pm25") return ids==="AM308-01";
  if (key==="watts") return members.length===4;
  return members.length>=3;
};

// Comparable windows have the exact same contributing devices. A grid shift,
// dropout, or change of interval must never appear as a reduction in consumption.
export function weekPairs(a, key, membership, end=a.end) {
  const dt = a.stepMinutes*60000;
  if (!a.sampled || !membership || end>a.end || end-14*DAY<a.start ||
      DAY%dt!==0 || (end-a.start)%dt!==0) return null;
  const index = new Map(a.rows.map(row=>[row.t,row]));
  const pairs=[];
  const total=DAY*7/dt;
  for(let t=end-7*DAY;t<end;t+=dt){
    const prev=t-7*DAY;
    const now=index.get(t)?.[key], before=index.get(prev)?.[key];
    const ids=membership.get(t)?.[key];
    if(!Number.isFinite(now) || !Number.isFinite(before) || !normalKey(key,ids) ||
       ids!==membership.get(prev)?.[key])continue;
    pairs.push({t,prev,now,before,diff:now-before});
  }
  const enough=pairs.length/total>=MIN_PAIRS;
  return {key,start:end-14*DAY,split:end-7*DAY,end,count:pairs.length,total,enough,
    before:enough?median(pairs.map(r=>r.before)):null,
    now:enough?median(pairs.map(r=>r.now)):null,
    delta:enough?median(pairs.map(r=>r.diff)):null,
    largest:enough?pairs.reduce((x,y)=>Math.abs(x.diff)>=Math.abs(y.diff)?x:y):null};
}

// A strictly forward-in-time reference. It is recalculated before adding each
// observation. No future data, no self-inclusion, no borrowing a nearby bin.
// The result is a screening prompt, not an automated fault classification.
export function references(a,key,membership){
  const pool=new Map(),ref=new Map(),runs=[];
  let run=null;
  const dt=a.stepMinutes*60000, floor=floors[key];
  if (!a.sampled || !floor) return {ref,runs,floor};
  for(const row of a.rows){
    const ids=membership?.get(row.t)?.[key];
    if(!normalKey(key,ids)||!Number.isFinite(row[key])){run=null;continue;}
    const bucket=dayType(row.t)+"|"+(row.t%DAY)+"|"+ids;
    const prior=pool.get(bucket)||[];
    if(prior.length>=4){
      const center=median(prior);
      const mad=median(prior.map(x=>Math.abs(x-center)));
      const radius=Math.max(3*mad,floor);
      const gap=row[key]-center;
      ref.set(row.t,{center,radius,n:prior.length,gap,mad});
      if(Math.abs(gap)>radius){
        const sign=Math.sign(gap);
        if(!run || run.sign!==sign || run.end!==row.t || run.ids!==ids){
          run={key,sign,start:row.t,end:row.t,ids,count:0,peak:row.t,delta:gap};
          runs.push(run);
        }
        run.end+=dt;run.count++;
        if(Math.abs(gap)>Math.abs(run.delta)){run.delta=gap;run.peak=row.t;}
      }else run=null;
    }else run=null;
    prior.push(row[key]); pool.set(bucket,prior);
  }
  return {ref,runs:runs.filter(r=>r.count>=3),floor};
}

export function profile(a,key,p,membership) {
  const grouped=new Map();
  for(const row of a.rows){
    const id=date(row.t);
    const block=grouped.get(id)||{id,count:0,expected:0,above:0,peak:null,values:[]};
    block.expected++;
    if(Number.isFinite(row[key])){
      block.values.push(row[key]); block.count++;
      if(row[key]>p[key] && ["co2","pm25"].includes(key))block.above++;
      if(!block.peak||row[key]>block.peak.value) block.peak={t:row.t,value:row[key]};
    }
    grouped.set(id,block);
  }
  const days=Array.from(grouped.values(),({values,...d})=>({...d,median:median(values)}));
  return {key,days,validDays:days.filter(d=>d.count>0).length,highDays:days.filter(d=>d.above>0).length,
    pairs:weekPairs(a,key,membership),...references(a,key,membership)};
}

// Attribute only intervals whose exact contributors also formed the room
// total. A missed reading on any plug excludes the interval from all plugs.
export function plugEvidence(a,snap){
  if(a.sampled || !a.bridgeStepMinutes || a.kWh==null || !snap.sources?.watts?.length)return [];
  const items = new Map(snap.sources.watts.map(id=>[id,{id,kWh:0,offKWh:0,hours:0,offHours:0,peak:null}]));
  for(const row of a.rows){
    if(!Number.isFinite(row.watts))continue;
    const readings=sourceAt(snap.history,"watts",row.t);
    if(readings.length!==items.size || readings.some(s=>!items.has(s.id)))return [];
    for(const {id,value} of readings){
      const item=items.get(id);
      item.kWh+=value*row.hours/1000;
      item.offKWh+=value*row.offHours/1000;
      item.hours+=row.hours;
      item.offHours+=row.offHours;
      if(row.offHours>0 && (!item.peak || item.peak.value<value)) item.peak={t:row.t,value};
    }
  }
  return [...items.values()].map(x=>({...x,share:a.offKWh>0 ? x.offKWh/a.offKWh : null}))
    .sort((x,y)=>y.offKWh-x.offKWh || x.id.localeCompare(y.id));
}

export function periodEvidence(a,p,snap){
  const expected = a.expected || a.rows.length + a.missing;
  const profiles={};
  const missingDevices=new Set([...(snap.history?.failed||[]),...(snap.unreportedSockets||[])]);
  const lost = REVIEW_KEYS.filter(k=>!a.stats[k]?.count);
  const sparse = [];
  for(const key of REVIEW_KEYS){
    if(!a.stats[key]?.count)continue;
    profiles[key]=profile(a,key,p,snap.membership);
    if(a.stats[key].count<expected)sparse.push(key);
  }
  // Coverage of the aggregate can be perfect even when a sensor is absent.
  const devices=[];
  for(const key of REVIEW_KEYS){
    const ids=key==="watts"?snap.history?.requiredSocketIds || [...new Set([...(snap.sources?.watts||[]),...(snap.unreportedSockets||[])])]
      :key==="pm25"?["AM308-01"]:SITE.envSensors;
    const available = new Map();
    for(const item of snap.membership?.values()||[]){
      for(const id of item[key]?.split("|")||[])if(id)available.set(id,(available.get(id)||0)+1);
    }
    for(const id of ids){
      const count=available.get(id)||0;
      if(!count)missingDevices.add(id);
      devices.push({id,key,count,expected});
    }
  }
  const runs=Object.values(profiles).flatMap(p=>p.runs).sort((a,b)=>b.count-a.count || b.end-a.end);
  return {profiles,devices,plugs:plugEvidence(a,snap),lost,sparse,missingDevices:[...missingDevices],runs,
    partial:devices.filter(d=>d.count<expected).length,expected};
}

export function findingsFor(a,p,snap,period) {
  const result=findIssues(a,p);
  if(!period)return result;
  const problems=period.partial || period.lost.length || period.missingDevices.length || snap.history.particleError;
  if(problems){
    const already=result.findIndex(i=>i.key==="data");
    if(already>=0)result.splice(already,1);
    const missing=period.devices.filter(d=>d.count<d.expected);
    const affected=[...new Set([...period.missingDevices,...missing.map(d=>d.id)])];
    result.push({key:"coverage",icon:"database",tone:"slate",affected,
      gaps:Math.max(a.expected-Math.min(...REVIEW_KEYS.map(k=>a.stats[k].count)),0),partial:period.partial,
      lost:period.lost, error:snap.history.particleError||null});
  }
  if(a.sampled){
    const plugs=a.rows.filter(r=>r.off&&r.watts!=null);
    const peak=plugs.reduce((r,s)=>!r||s.watts>r.watts?s:r,null);
    if(peak && peak.watts>0)result.push({key:"meter",metric:"watts",icon:"plug",tone:"blue",peak:peak.t,
      count:plugs.length,mid:median(plugs.map(r=>r.watts)),max:peak.watts});
    const run=period.runs[0];
    if(run)result.push({key:"shift",metric:run.key,icon:"wave-sine",tone:"amber",run,peak:run.peak,runsCount:period.runs.length});
  }
  for(const issue of result){
    const prof=period.profiles[issue.key];
    if(prof) {issue.highDays=prof.highDays;issue.validDays=prof.validDays;}
  }
  return result.map(item=>describeIssue(item,a,p,"zh"));
}

// The sampled view cannot reuse the copy about interval means or energy.
export function describeIssue(item,a,p,lang){
  const L=(zh,tw,en)=>lang==="en"?en:lang==="zh-Hant"?tw:zh;
  const out=localizeIssue(item,a,p,lang);
  if(item.key==="coverage"){
    const ids=item.affected.join(" · ");
    const names={temp:L("温度","溫度","Temperature"),rh:L("相对湿度","相對濕度","RH"),watts:L("插座功率","插座功率","Plug power")};
    const missing=item.lost.map(k=>names[k] || metrics[k][0]).join(" / ");
    const lack=item.gaps?L(`单项最多缺 ${item.gaps} / ${a.expected} 窗`,`單項最多缺 ${item.gaps} / ${a.expected} 窗`,`Up to ${item.gaps}/${a.expected} windows missing per metric`)
      : L("房间汇总有值，部分设备缺读","房間匯總有值，部分設備缺讀","Room values available. Partial sensor coverage.");
    const hard=item.error||item.lost.length;
    return {...item,title:hard?L("部分指标无法判断","部分指標無法判斷","Incomplete measurements"):L("采集完整性复核","採集完整性複核","Check data coverage"),
      short:lack,
      evidence:[lack,ids,missing&&L("缺少","缺少","Unavailable")+" "+missing,item.error&&"AM308 · "+item.error].filter(Boolean).join(" · "),
      next:L("查看各设备缺测时间，区分请求边界、网络延迟和设备离线。","查看各設備缺測時間，區分請求邊界、網絡延遲和設備離線。","Check device gaps against query boundaries, network delays and outages."),
      caveat:L("缺测不代表零或运行正常。","缺測不代表零或運行正常。","Missing readings are unknown, never zero.")};
  }
  const sampledNote=L("每个窗口只取末次上报，不能据此推算持续时长、能耗或节能实绩。","每個窗口只取末次上報，不能據此推算持續時長、能耗或節能實績。","Each window retains its last observation only. Duration, energy and savings are not inferred.");
  if(item.key==="meter"){
    const m=fmt(item.mid,2)+" W";
    return {...item,title:L("排程外插座负荷","排程外插座負荷","After-hours plug load"),
      short:L(`中位数 ${m} · ${item.count} 个样本`,`中位數 ${m} · ${item.count} 個樣本`,`Median ${m} · ${item.count} samples`),
      evidence:L(`仅统计完全在排程外且四个插座均有读数的窗口。峰值 ${fmt(item.max)} W，窗口起点 ${stamp(item.peak)}。`,`僅統計完全在排程外且四個插座均有讀數的窗口。峰值 ${fmt(item.max)} W，窗口起點 ${stamp(item.peak)}。`,`Only complete groups fully outside the schedule. Peak ${fmt(item.max)} W in the window starting ${stamp(item.peak)}.`),
      next:L("先确认常开设备用途，再复测可调整的负荷。","先確認常開設備用途，再複測可調整的負荷。","Identify essential loads before rechecking flexible loads."),caveat:sampledNote};
  }
  if(item.key==="shift"){
    const r=item.run;
    const label=({temp:L("温度","溫度","Temperature"),rh:L("湿度","濕度","Humidity"),watts:L("功率","功率","Power")})[r.key]||metrics[r.key][0];
    const magnitude=(r.delta>0?"+":"")+fmt(r.delta,2)+" "+(r.key==="rh"?L("个百分点","個百分點","pp"):metrics[r.key][1]);
    const when=stamp(r.start)+" – "+stamp(r.end);
    return {...item,title:label+L(" 持续偏离基线"," 持續偏離基線"," baseline shift"),
      short:L(`连续 ${r.count} 个样本 · 最大偏差 ${magnitude}`,`連續 ${r.count} 個樣本 · 最大偏差 ${magnitude}`,`${r.count} samples · largest shift ${magnitude}`),
      evidence:when+" · "+L("与此前同一时段、同类日期和相同设备的中位数比较。","與此前同一時段、同類日期和相同設備的中位數比較。","Compared with the earlier median at the same time of day, day type and sensors."),
      next:L("核对该时段的占用和设备记录，再用独立测量复核。","核對該時段的佔用和設備記錄，再用獨立測量複核。","Review occupancy and plant logs, then verify with an independent reading."),
      caveat:L("偏离仅作筛查，不能据此判定设备故障。","偏離僅作篩查，不能據此判定設備故障。","A screening prompt, not a fault diagnosis.")+" "+sampledNote};
  }
  if(a.sampled && ["pm25","co2"].includes(item.key)){
    const key=item.key,unit=metrics[key][1],peak=a.rows.find(r=>r.t===item.peak)[key];
    const high=item.runs.reduce((s,r)=>s+r.count,0);
    const level=fmt(p[key])+" "+unit;
    const when=stamp(item.peak)+"–"+clock(item.peak+a.stepMinutes*60000);
    return {...out,
      short:L(`${item.highDays}/${item.validDays} 个有值日越线 · 峰值 ${fmt(peak)} ${unit}`,`${item.highDays}/${item.validDays} 個有值日越線 · 峰值 ${fmt(peak)} ${unit}`,`Above limit on ${item.highDays}/${item.validDays} dates · Peak ${fmt(peak)} ${unit}`),
      evidence:L(`${when} 的窗口样本达到 ${fmt(peak)} ${unit}。${a.stats[key].count} 个有效样本中，${high} 个高于 ${level}。`,`${when} 的窗口樣本達到 ${fmt(peak)} ${unit}。${a.stats[key].count} 個有效樣本中，${high} 個高於 ${level}。`,`Peak ${fmt(peak)} ${unit} in ${when}. ${high} of ${a.stats[key].count} valid observations above ${level}.`),
      companion:out.companion?.replace("同一时刻","同一窗口").replace("同一時間","同一窗口").replace("At the same time","Same window"),
      caveat:sampledNote+L("筛查结果不用于空气质量认证。","篩查結果不用於空氣質素認證。"," Screening only, not an IAQ certification.")};
  }
  return out;
}
