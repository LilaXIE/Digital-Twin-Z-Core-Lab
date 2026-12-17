// A browser-local work order contains only a small, frozen account of the
// investigation. Do not retain the assistant thread or the sensor streams.
import { hkDate, loggedTime, windowTime } from "../../review/cases.js";
import { metrics, fmt } from "../../review/findings.js";
import { validSample, AIR } from "../../shared/history-grid.js";

const HK=8*3600000, minute=60000;
const keys={co2:"co2",pm25:"pm25",temp:"temperature",rh:"humidity"};
const valid=(key,value)=>Object.hasOwn(keys,key)&&validSample(keys[key],value);
const time=ms=>Number.isSafeInteger(ms)&&ms>0&&ms<8640000000000000-HK;
const cap=n=>fmt(n,3);

export function caseDraft(seed,L) {
  const {at,key,event,reading,action}=seed||{};
  if(!time(at)||!Object.hasOwn(keys,key))return null;
  const name={co2:"CO₂",pm25:"PM₂.₅",temp:L("温度","溫度","Temperature"),rh:L("湿度","濕度","Humidity")}[key];
  const unit=metrics[key][1];
  const value=n=>cap(n)+" "+unit;
  const description=[];
  const base={column:key,recorded:at,method:"points",step:1,partial:[],measure:null,sensors:[],
    source:"ZB202 · "+L("自动调查","自動調查","Investigation")+" · HKT"};
  const order={kind:"site",scope:"ZB202",key:"check-"+key,title:name+" · "+L("现场核查","現場核查","Field check"),base,events:[]};
  if(event){
    // Use the *first three* samples, not a rolling last date. Re-running a
    // continuing event then resolves to the same order even after closure.
    const {start,confirmed,step,origin,first,limit,kind,status,left,recovery}=event;
    if(step!==20||!time(start)||start%(step*minute)!==0||confirmed!==start+2*step*minute||
      confirmed+step*minute>at+HK||!["change","baseline","level"].includes(kind)||
      !["interrupted","open","recovered"].includes(status)||!Number.isFinite(limit)||
      !Array.isArray(origin)||origin.length>AIR.length||!origin.every(r=>AIR.includes(r?.id)&&valid(key,r.value))||
      new Set(origin.map(r=>r.id)).size!==origin.length||
      (key==="pm25"?origin.length!==1||origin[0]?.id!=="AM308-01":origin.length<3)||
      !Array.isArray(first)||first.length!==3||!first.every(n=>valid(key,n)))return null;
    const sorted=origin.map(r=>r.value).sort((a,b)=>a-b);
    if(Math.abs((sorted[Math.floor(sorted.length/2)]+sorted[Math.floor((sorted.length-1)/2)])/2-first[0])>0.001)return null;
    if(status==="recovered"&&(!time(recovery)||recovery<=confirmed||recovery+step*minute>at+HK))return null;
    Object.assign(base,{start,end:confirmed+step*minute,step,method:"samples",sensors:origin.map(r=>r.id).sort()});
    if(kind==="level"&&["pm25","co2"].includes(key)){
      if(!(limit>0)||!first.every(v=>v>limit))return null;
      order.key=key;
      base.measure={type:key,value:Math.max(...first),count:3,high:3,limit};
    }else if(kind!=="level")order.key="shift";
    description.push(L("首窗","首窗","First slot")+" "+windowTime(start)+" HKT · "+value(first[0])+" · "+
      L("首窗边界","首窗邊界","first boundary")+" "+value(limit),
      origin.map(r=>r.id+" "+value(r.value)).join(" · "),
      L("前三窗末次采样","前三窗末次採樣","First three slot samples")+" · "+first.map(cap).join(" → ")+" "+unit+" · "+
      L("确认窗","確認窗","confirmed slot")+" "+windowTime(confirmed)+" HKT");
    if(left)description.push(L("此前不可比，实际起点未知。","此前不可比，實際起點未知。","No comparable prior slot. Onset unknown."));
    description.push(status==="recovered"?
      L("调查时已确认回到该参考带","調查時已確認回到該參考帶","Return to this band confirmed at investigation")+" · "+windowTime(recovery)+" HKT":
      status==="interrupted"?L("调查时后续证据中断。","調查時後續證據中斷。","Subsequent evidence interrupted at investigation."):
      L("调查时尚未确认恢复。","調查時尚未確認回復。","No confirmed recovery at investigation."));
  }
  if(reading&&time(reading.at)&&reading.at<=at&&valid(key,reading.value)){
    if(!event){
      // A single snapshot gets a minute label, not a one-minute average.
      base.start=Math.floor(reading.at/minute)*minute+HK;
      base.end=base.start+minute;
      if(key==="pm25")base.sensors=["AM308-01"];
      description.push(L("单次读数，未确认事件首窗。时段仅标记所在分钟。","單次讀數，未確認事件首窗。時段僅標示所在分鐘。","Single reading. No confirmed event onset. The range labels its clock minute only."));
      if(key!=="pm25")description.push(L("室内汇总读数，未绑定单个测点。","室內彙總讀數，未綁定單一測點。","Room aggregate. No individual sensor binding."));
    }
    description.push(L("调查读数","調查讀數","Investigation reading")+" · "+
      new Date(reading.at+HK).toISOString().slice(0,19).replace("T"," ")+" HKT · "+value(reading.value));
  }else if(!event)return null;
  base.detail=description.join("\n");
  return {order,action:typeof action==="string"?action.slice(0,1000):""};
}

export function comparisonRecord(key,{at="",device="",local="",reference="",note=""},L,now=Date.now()) {
  const fields=[at,device,local,reference].map(v=>String(v).trim());
  if(fields.every(v=>!v))return {note};
  const [stamp,source,reading,referenceReading]=fields;
  const wall=Date.parse(stamp+"Z");
  if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(stamp)||!time(wall)||
    new Date(wall).toISOString().slice(0,16)!==stamp||wall>now+HK)return {error:"time"};
  if(!source||source.length>80||/[\r\n]/.test(source)||!note.trim())return {error:"explain"};
  const nums=[reading,referenceReading];
  if(!nums.every(s=>/^-?\d+(?:\.\d{1,3})?$/.test(s)&&valid(key,Number(s))))return {error:"value"};
  const diff=Number(reading)-Number(referenceReading);
  const unit=metrics[key][1];
  const line=[L("人工对照","人工對照","Manual comparison"),windowTime(wall)+" HKT",
    L("现场","現場","Site")+" "+reading+" "+unit,
    L("参照","參照","Reference")+" "+source+" "+referenceReading+" "+unit,
    L("现场减参照","現場減參照","Site minus reference")+" "+(diff>0?"+":"")+cap(diff)+" "+(key==="rh"?L("个百分点","個百分點","pp"):unit)];
  return {note:line.join(" · ")+"\n"+note.trim()};
}

export function handoverText(item,copy,L) {
  const initial=item.base;
  const proof=v=>[windowTime(v.start)+" – "+windowTime(v.end)+(item.kind==="file"?"":" HKT"),
    v.sensors.join(" · "),copy.describe(v),v.detail,v.source,
    v.recorded==null?"":L("取证时间","取證時間","Captured")+" "+loggedTime(v.recorded)+" HKT"].filter(Boolean).join("\n");
  const events=item.events.map((e,i)=>[
    "#"+(i+1)+" · "+loggedTime(e.at)+" HKT · "+copy.status(e.status),
    (e.owner||L("待分配","待分配","Unassigned"))+" · "+L("复核日期","複核日期","Due")+" "+e.due,
    e.action,e.note,e.observation?proof(e.observation):""].filter(Boolean).join("\n"));
  return [item.scope+" · "+copy.label(item)+" · #"+item.id,
    L("工单记录仅描述人工处理进度，结单不代表读数恢复。","工單紀錄僅描述人工處理進度，結單不代表讀數回復。","Work status records manual follow-up. Closing an order does not establish recovery."),
    proof(initial),...events].join("\n\n");
}

export function unsavedText(item,change,copy,L) {
  return [L("未保存的工单草稿。此文件不代表工单已创建或状态已更新。","未儲存的工單草稿。此檔案不代表工單已建立或狀態已更新。","Unsaved draft. No order or status change is confirmed."),
    item.scope+" · "+copy.label(item),
    item.base.detail,item.base.source,
    change.status?L("拟定状态","擬定狀態","Proposed status")+" · "+copy.status(change.status):"",
    change.owner,change.due,change.action,change.note].filter(Boolean).join("\n\n");
}

export function downloadHandover(item,copy,L,draft=null) {
  const link=document.createElement("a");
  const text="\uFEFF"+(draft?unsavedText(item,draft,copy,L):handoverText(item,copy,L));
  link.href=URL.createObjectURL(new Blob([text],{type:"text/plain;charset=utf-8"}));
  link.download="ZB202-"+(draft?"draft":item.id.slice(0,8))+"-"+hkDate()+".txt";
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),4000);
}
