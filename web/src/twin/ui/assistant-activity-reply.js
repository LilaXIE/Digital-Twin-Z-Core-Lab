import {pick} from "../i18n.js";

const L=(zh,hant,en)=>pick({zh,"zh-Hant":hant,en});
const guidance=()=>({
  needTime:L("这一天几点开始？请按香港时间输入整点或半点，例如 14:30。","這一天幾點開始？請按香港時間輸入整點或半點，例如 14:30。","When on this date should we start? Use the hour or half hour in Hong Kong time, e.g. 14:30."),
  needPeople:L("包括已在场的人，一共几位？请输入 1 至 10 人。","包括已在場的人，一共幾位？請輸入 1 至 10 人。","How many people in all, including those already there? Enter 1–10 people."),
  needDuration:L("总时长是 30、45 还是 60 分钟？","總時長是 30、45 還是 60 分鐘？","Is the total duration 30, 45 or 60 minutes?"),
  people:L("请填写总人数，支持 1 至 10 人。","請填寫總人數，支援 1 至 10 人。","Enter a total of 1–10 people."),
  duration:L("请指定 30、45 或 60 分钟的总时长。","請指定 30、45 或 60 分鐘的總時長。","Choose a total duration of 30, 45 or 60 minutes."),
  flex:L("请确认能否预读。可说「8 人 60 分钟，可提前 15 分钟预读」或「8 人 60 分钟，全程同处」。预读可选 15 或 30 分钟，至少留 30 分钟同处。",
    "請確認能否預讀。可說「8 人 60 分鐘，可提前 15 分鐘預讀」或「8 人 60 分鐘，全程同處」。預讀可選 15 或 30 分鐘，至少留 30 分鐘同處。",
    "Please specify whether advance reading is allowed. Try “8 people, 60 min, allow 15 min pre-reading” or “8 people, 60 min, no split”. Allow 15 or 30 minutes and keep at least 30 together."),
  time:L("请指定香港时间的未来整点或半点，例如「明天 14:30，8 人开会 60 分钟」。省略时间会试算下一个可用时段。",
    "請指定香港時間的未來整點或半點，例如「明天 14:30，8 人開會 60 分鐘」。省略時間會試算下一個可用時段。",
    "Use a future hour or half hour in Hong Kong, e.g. “8 people, 60 min tomorrow at 14:30”. Omit the time to try the next available slot."),
  booking:L("我可以在 ZB202 预演会议。没有创建、取消预约或更改设备。","我可以在 ZB202 預演會議。沒有建立、取消預約或更改設備。","I can model a meeting at ZB202. No booking, cancellation or equipment change was made."),
  scope:L("请一次试算一组条件，例如「8 人开会 60 分钟」。人数指全场总人数。","請一次試算一組條件，例如「8 人開會 60 分鐘」。人數指全場總人數。","Try one scenario such as “8 people meeting for 60 minutes”. Include everyone in the room."),
  offline:L("会议预演需要连接 ZB202 实时数据。请退出回放并检查连接。","會議預演需要連接 ZB202 即時數據。請退出重播並檢查連線。","Meeting plans need a live ZB202 connection. Leave replay and check connectivity.")
});

// Actions are replayable questions. Freeze the exact Hong Kong start when
// trying a different split, even if the next opening changes in the meantime.
function compareQuestion({people,duration,start},minutes){
  const when=new Date(start+8*3600000).toISOString().slice(0,16).replace("T"," ")+" HKT";
  const zh=people+" 人开会 "+duration+" 分钟，"+(minutes?"可提前 "+minutes+" 分钟预读":"全程同处");
  const hant=people+" 人開會 "+duration+" 分鐘，"+(minutes?"可提前 "+minutes+" 分鐘預讀":"全程同處");
  const en=people+" people meeting for "+duration+" min, "+(minutes?"allow "+minutes+" min pre-reading":"no split");
  return when+" · "+L(zh,hant,en);
}

export async function activityReply(request,{live,signal},planner){
  const issue=live?request?.issue:"offline";
  const help=key=>({mode:"activity",
    text:(key==="needTime"?new Date(request.pendingDay+8*3600000).toISOString().slice(0,10)+" · ":"")+guidance()[key],cards:[],sources:[],actions:[],
    activity:key.startsWith("need")?request:null,
    followups:["scope","time","booking","people","duration","flex"].includes(key)?["activity"]:[]});
  if(issue||!request?.intent)return help(issue||"scope");
  signal?.throwIfAborted();
  const lock=request.locked?{locked:true}:{};
  const answer=await planner({...request.intent,...lock},{signal,compare:request.compare===true});
  signal?.throwIfAborted();
  if(!answer)return help("offline");
  const intent={...request.intent};
  const actions=[...(answer.actions||[])];
  if(Number.isSafeInteger(answer.start)){
    if(intent.start&&answer.start!==intent.start)return help("time");
    intent.start=answer.start;
    actions.unshift({kind:"activity",intent:{...intent,...lock},label:L("查看活动规划","查看活動規劃","Open activity plan")});
    if(intent.flex)actions.splice(1,0,{
      kind:"activity-change",question:compareQuestion(intent,0),
      label:L("改为全程同处","改為全程同處","Keep everyone together")
    });
    const minutes=request.compare?0:answer.askFlex===30?30:15;
    if(!request.locked&&minutes>intent.flex&&intent.duration-minutes>=30)actions.splice(1,0,{
      kind:"activity-change",question:compareQuestion(intent,minutes),
      label:L("可预读 "+minutes+" 分钟","可預讀 "+minutes+" 分鐘","Allow "+minutes+" min pre-reading")
    });
  }
  return {...answer,mode:"activity",actions,activity:{intent,locked:request.locked,askFlex:answer.askFlex}};
}
