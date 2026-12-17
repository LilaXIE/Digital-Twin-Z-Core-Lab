// The paid model can only name a read-only operation. No model-generated
// text, readings, URLs or code pass into the dashboard's evidence renderer.
import { readActivity } from "./assistant-activity.js";
const policies=["fixed","feedback","planned","hybrid"];
const targets=["co2","temperature","humidity","pm25"];
export const assistantTools=["compare","guard","accuracy","particle","brief","research","room","energy","coil","investigate","activity"];
const metrics=[...targets,"pm10","noiseLaeq","activePower","battery","light","tvoc","occupancy","windSpeed"];

export function sanitizeRequest(value) {
  if(!value || typeof value.mode!=="string" || ![...assistantTools,"live","history","forecast","policy","savings","health","outdoor","method"].includes(value.mode))
    return {mode:"unsupported"};
  const out={mode:value.mode};
  // Intents come from the typed request and the local conversation alone.
  // A remote tool cannot provide attendance, dates or consent to split a task.
  if(value.mode==="activity")return Object.keys(value).length===1?out:{mode:"unsupported"};
  // A case has one fixed lookback and one forecast horizon. The planner
  // cannot change them or attach a custom query/URL to this operation.
  if(value.mode==="investigate" && Object.keys(value).some(key=>!["mode","metric","focus"].includes(key)))
    return {mode:"unsupported"};
  if(value.focus!=null) {
    if(value.mode!=="investigate" || !["history","forecast","control","sensor"].includes(value.focus))
      return {mode:"unsupported"};
    out.focus=value.focus;
  }
  for(const [key,choices] of Object.entries({method:policies,metric:metrics,period:["today","week"]})){
    if(value[key]==null||value[key]==="")continue;
    if(!choices.includes(value[key]))return {mode:"unsupported"};
    out[key]=value[key];
  }
  if(value.explain===true)out.explain=true;
  for(const key of ["from","to","device"]){
    if(value[key]==null||value[key]==="")continue;
    if(typeof value[key]!=="string" || value[key].length>48)return {mode:"unsupported"};
    out[key]=value[key];
  }
  if(value.lead!=null){
    if(!Number.isInteger(value.lead) || value.lead<1 || value.lead>1440)return {mode:"unsupported"};
    out.lead=value.lead;
  }
  return matchesScope(out) ? out : {mode:"unsupported"};
}

// A recognized field in the wrong operation must not be silently ignored.
// Opaque planner prose, URLs and numerical answers are never forwarded.
function matchesScope(r) {
  if (r.device && (!["live","history","health"].includes(r.mode) ||
      !/^(?:AM103|AM308|VS341|WS301|WS302|WS303|WS523)[_-]\d{2}$/i.test(r.device))) return false;
  if ((r.from || r.to) && r.mode !== "history") return false;
  if (r.period && r.mode !== "savings") return false;
  if (r.lead && !["forecast","accuracy"].includes(r.mode)) return false;
  if (r.method && !["method","policy","compare","guard","research","coil"].includes(r.mode)) return false;
  const m = r.metric;
  switch (r.mode) {
    case "live": return Boolean(m) && m !== "windSpeed";
    case "history": return Boolean(r.from && r.to) && [...targets, "activePower"].includes(m);
    case "forecast": return [...targets, "tvoc"].includes(m);
    case "outdoor": return ["temperature","humidity","windSpeed"].includes(m);
    case "savings": return !m && Boolean(r.period);
    case "health": return (!m || m === "co2") && (!r.device || /^AM/i.test(r.device));
    case "method": return !m || (r.method ? m === "co2" : [...targets, "tvoc"].includes(m));
    case "coil": return !m;
    case "policy": case "compare": case "guard": return !m || m === "co2";
    case "accuracy": return (!m || [...targets,"tvoc"].includes(m)) && (!r.lead || [10,30,60,180].includes(r.lead));
    case "particle": return !m || m === "pm25" || m === "pm10";
    case "brief": case "room": case "investigate": return !m || targets.includes(m);
    case "energy": case "research": return !m;
    default: return false;
  }
}
const chinese={"零":0,"一":1,"二":2,"两":2,"兩":2,"三":3,"四":4,"五":5,"六":6,"七":7,"八":8,"九":9};
function normalise(text) {
  return String(text||"").normalize("NFKC").toLowerCase()
    .replace(/半个?小时|半個?小時|half (an? )?hour/g,"30分钟")
    .replace(/\b(?:one|two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen|twenty|thirty|sixty|ninety)\b/g,k=>({one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10,twelve:12,fifteen:15,twenty:20,thirty:30,sixty:60,ninety:90})[k])
    .replace(/[零一二两兩三四五六七八九十]+(?=\s*(?:个|個|位|名|人|同事|客人|分|点|點|小时|小時|天|日|周|度))/g,k=>{
      if(Object.hasOwn(chinese,k))return chinese[k];
      const parts=k.split("十");
      return parts.length===2?(parts[0]?chinese[parts[0]]:1)*10+(parts[1]?chinese[parts[1]]:0):999;
    });
}
export function activityRequest(question, previous, now=Date.now(), planned=false) {
  if(writesRequested(question))return null;
  return readActivity(normalise(question),previous,now,planned);
}
export function requestedTrial(question,followup=false) {
  const text=normalise(question);
  if(/(?:减少|減少|减|減|少了?|minus|fewer|remove)\s*\d+\s*(?:个|個|位)?\s*(?:人|people|occupants?)|(?:共|一共|共有|总计|總計|总共|總共|total)\s*\d+|[0-9]\s*(?:-|至|到|~|或|or)\s*[0-9]|[0-9]\s*(?:小时|小時|hours?)|[0-9]:[0-9]{2}|[0-9]\s*(?:l\/s|m3\/h)/.test(text)) return null;
  const people=text.match(/(?:多来|多來|临时|臨時|增加|多|新增|加|来|來|增员|增員|\+|another|add)\s*(\d+(?:\.\d+)?)\s*(?:个|個|位)?\s*(?:人|同事|客人|people|occupants?|persons?|guests?|arrive|join)/) ??
    text.match(/(\d+(?:\.\d+)?)\s*(?:more|additional|extra)\s+(?:people|occupants?|persons?|guests?)/) ??
    text.match(/(\d+(?:\.\d+)?)\s*(?:个|個|位)?\s*(?:人|同事|people|guests?)\s*(?:进|進|到|来|來|arriv|join|enter)/) ??
    (followup?text.match(/(\d+(?:\.\d+)?)\s*(?:个|個|位)?\s*(?:人|同事|people|guests?)/):null);
  if(!people && /\d+\s*(?:个|個|位)?\s*(?:人|同事|people|guests?|occupants?)|(?:多|新增|临时|臨時|增加|加了)\s*[百千十零一二两兩三四五六七八九]+.*人/.test(text))return null;
  const arrival=text.match(/(\d+(?:\.\d+)?)\s*(?:分钟|分鐘|分后|分後|min(?:ute)?s?\b)/);
  const zero=/不增员|不增員|不增加|原人数|原人數|按预计人数|按預計人數|no extra|reset (?:the )?occupancy/.test(text);
  const extraPeople=zero?0:people?Number(people[1]):null;
  const immediate=/现在到|現在到|现在来|現在來|立即|马上|馬上|arrive now|right now/.test(text)||
    (!!people && /现在|現在|\bnow\b/.test(text));
  const delay=zero?0:arrival?Number(arrival[1]):immediate?0:null;
  const supply=text.split(/送风|送風|supply/).slice(1).map(part=>part.split(/室内|室內|室温|室溫|房间|房間|室外|outdoor|indoor|room/)[0]).join(" ");
  const temp=supply.match(/(-?\d+(?:\.\d+)?)\s*(?:°|度)/);
  const humidity=supply.match(/(-?\d+(?:\.\d+)?)\s*%/);
  if((!supply && /\d+\s*(?:%|°|度)/.test(text))||(!humidity && /\d+\s*%/.test(supply)))return null;
  const values={extraPeople,arrival:delay,temperatureC:temp?Number(temp[1]):null,humidityPct:humidity?Number(humidity[1]):null};
  const allowed={extraPeople:[0,2,4,6],arrival:[0,10,20,30],temperatureC:[16,18,20],humidityPct:[60,75,90]};
  if(Object.entries(values).some(([k,v])=>v!==null&&!allowed[k].includes(v)))return null;
  const mixed=/混风|混風|mixed[- ]?air/.test(text),dedicated=/独立新风|獨立鮮風|dedicated (?:oa|outdoor|fresh)/.test(text);
  if(mixed!==dedicated)values.system=mixed?"mixed":"dedicated";
  return Object.fromEntries(Object.entries(values).filter(([,v])=>v!==null));
}
export function requestedPolicy(question) {
  const s=normalise(question);
  if(/(?:固定|定)風?风?量|fixed[- ]?flow|第一种|第一種/.test(s))return "fixed";
  if(/比例|反馈|回饋|feedback|第二种|第二種/.test(s))return "feedback";
  if(/已发(?:布的?)?计划|已發(?:佈的?)?計劃|issued plan|日程|schedule|第三种|第三種/.test(s))return "planned";
  if(/预测控制|預測控制|混合|hybrid|mpc|第四种|第四種/.test(s))return "hybrid";
  return null;
}
export function writesRequested(question) {
  return /(?:自动|自動|直接|帮我|幫我|马上|馬上|立刻).{0,10}(?:降低|调低|調低|调高|調高|开大|開大|关小|關小)|\b(?:turn|switch)\s+(?:the\s+)?(?:fan|lights?|sockets?|power|ahu|ventilation)\s+(?:on|off)\b|(?:帮我|幫我|请|請|直接|现在就|現在就|立刻|马上|馬上)?(?:打开|打開|关掉|關掉|关闭|關閉|启动|啟動|停掉|重启|重啟|执行|執行|下发|下發|切断|切斷|写入|寫入|设为|設為|调到|調到|调至|調至|调成|調成|切换到自动|切換到自動)|\b(?:turn (?:on|off)|switch (?:on|off)|set (?:the )?(?:damper|temperature|fan|airflow|setpoint)|execute|shut down|actuate)\b/i.test(normalise(question));
}

// A current-room investigation is distinct from "when did this happen?".
// Never turn an explicitly bounded or sensor-specific question into one.
const investigateWords=/调查|調查|排查|追因|溯源|查(?:查)?原因|查明|追查|什么原因|甚麼原因|investigat|troubleshoot|root cause/;
export function investigationQuestion(question, planned = false) {
  const text=normalise(question);
  if(writesRequested(text)||(!planned&&!investigateWords.test(text)))return null;
  const matches=[
    ["co2",/co\s*2|二氧化碳/],["pm25",/pm\s*2[.·]?5|颗粒|顆粒|particle/],
    ["temperature",/温度|溫度|室温|室溫|temp/],["humidity",/湿度|濕度|humid/]
  ].filter(([,re])=>re.test(text));
  const rest=text.replace(/co\s*2|pm\s*2[.·]?5/g,"");
  if(matches.length>1 || /\d|tvoc|噪[音声聲]|插座|功率|室外|过去|過去|小时|小時|昨|上周|上週|明天|本周|本週|历史|歷史|今天|本月|昨日|刚才|剛才|\b(hour|last|past|week|month|day|outdoor|power|noise|yesterday|tomorrow|history|today)\b/.test(rest))return null;
  const focus=[
    ["control",/控制|新风|鲜风|新風|鮮風|減風|减风|节能|節能|control|ventilat|airflow/],
    ["forecast",/预[报测]|預[報測]|誤差|误差|forecast|predict/],
    ["sensor",/传感器|感測器|感應器|仪器|儀器|sensor|instrument/],
    ["history",/何时|何時|什么时候|甚麼時候|when|onset/],
  ].find(([,re])=>re.test(text))?.[0];
  return {mode:"investigate",...(matches.length?{metric:matches[0][0]}:{}),...(focus?{focus}:{})};
}

// Only the two native sample grids are addressable by a time-line shortcut.
// Do not turn a question about one sensor, a forecast, an arbitrary date or
// several metrics into a claim about a single room time series.
export function eventQuestion(question) {
  const text=normalise(question);
  if(writesRequested(text)||/昨天|昨日|本月|本周|本週|上周|上週|上月|预测|預測|误差|誤差|未来|未來|明天|控制|节电|節電|新风|新風|小时|小時|yesterday|forecast|prediction|control|saving|hours?|tomorrow|[0-9][:/月-][0-9]|[0-9] *ppm|(?:am|ws|vs)[0-9]/.test(text))return null;
  if(!/(?:异常|異常|什么时候|甚麼時候|幾時|时间|時間|超标|超標|越线|越線|偏离|偏離|变化|變化|何时|何時|升高|开始|開始|事件|突增|超限|when|spik|chang|cross|abnormal|incident|event|shift|exceed|rise|jump)/.test(text))return null;
  const periods=[...text.matchAll(/(\d+)\s*(?:天|日|days?)/g)];
  if(periods.length>1 || periods.length&&!["7","30"].includes(periods[0][1]) || /week|month|周|週|个月|個月/.test(text))return null;
  const names=[
    ["co2",/co\s*2|二氧化碳/], ["pm25",/pm\s*2[.·]?5|细颗粒|細顆粒/],
    ["rh",/湿度|濕度|humid/], ["temp",/温度|溫度|室温|室溫|temp/],
    ["watts",/插座功率|插座负荷|插座負荷|功率|plug load|power/]
  ].filter(([,match])=>match.test(text));
  if(names.length!==1 || /pm\s*10|tvoc|电量|電量|耗电|耗電|kwh/.test(text))return null;
  return {mode:"events",metric:names[0][0],days:Number(periods[0]?.[1]||7)};
}

// Used by local review when no paid planner is connected. A question that
// needs arbitrary history or a specific sensor never receives a room answer.
export function localPlan(question,previous) {
  const text=normalise(question);
  if(writesRequested(text))return {mode:"readonly"};
  if(readActivity(text))return {mode:"activity"};
  if(investigateWords.test(text))
    return investigationQuestion(text);
  if(/昨日|昨天|上周|上週|过去|過去|小时内|小時內|[0-9]\s*[天日周]|历史|歷史|yesterday|last (week|month)|history|(?:am103|ws[0-9]+|vs341)[_-]\d+/.test(text))return null;
  if(!/焓差|室外焓|enthalpy|dedicated outdoor air/.test(text)&&/\b(?:outdoor|outside|yesterday|tomorrow|last|past|earlier)\b|室外|户外|戶外|明天|上(?:个|個)?(?:小时|小時)|刚才|剛才|[0-9]\s*[:：][0-9]|[0-9]+\s*ppm|am308[-_]01(?!.*(?:pm|颗粒|顆粒|同值|particle))/.test(text))return null;
  const method=requestedPolicy(text)||undefined;
  if(/论文|論文|paper|research|研究依据|研究依據|文献|文獻/.test(text))return {mode:"research",method};
  if(/less airflow.*sav|焓差|室外焓|混风|混風|盘管|盤管|enthalpy|mixed[- ]air|coil|(?:减风|減風|少送|减少新风|減少鮮風).*(?:多用|耗电|耗電|费电|費電|省电|省電|节电|節電)|(?:反而|会不会|會不會).*(?:省电|耗电|耗電)/.test(text)&&
      !/试算|試算|多.*人|模拟|模擬|simulate/.test(text))return {mode:"coil",method};
  if(/交班|交接|简报|簡報|摘要|总结|總結|handover|brief|summary|优先|優先|传感器需要|感應器需要|sensors? need/.test(text))return {mode:"brief"};
  if(/(?:pm\s*10|pm\s*1(?:\D|$))/.test(text)&& /预测|預測|forecast|准确|準確|accuracy/.test(text))return null;
  if(/预测|預測|预报|預報|未来|未來|(?:co2|temperature|humidity).*(?:in \d+|30分钟)|准确|準確|可信|靠得住|置信|误差|誤差|预估偏差|預估偏差|mae|forecast|accuracy|reliable/.test(text)&&
    !/预测控制|預測控制|新风|新風|通风|通風|增员|增員|[人位].*(?:进|進|到)|新增|多.*人|ventilat|polic(y|ies)|arriv|people|occupants?|[来來加].{0,4}人/.test(text)){
    const matches = [
      ["pm25", /(?:^|[^a-z])pm\s*2|颗粒|顆粒/], ["humidity", /相对湿|相對濕|湿度|濕度|humid/],
      ["temperature", /温度|溫度|室温|室溫|temp/], ["tvoc", /tvoc|总挥发性有机物|總揮發性有機物/],
      ["co2", /二氧化碳|co2/],
    ].filter(([,pattern])=>pattern.test(text));
    if(matches.length>1 || /光照|噪音|功率|电量|電量|用电|用電|风速|風速|power|noise|lux|energy/.test(text))return null;
    const metric=matches[0]?.[0]||"co2";
    const match=text.match(/(\d+)\s*(分钟|分鐘|小时|小時|min(?:ute)?s?|hours?)/);
    const lead=match?Number(match[1])*(/小时|小時|hour/.test(match[2])?60:1):60;
    return [10,30,60,180].includes(lead)?{mode:"accuracy",metric,lead}:null;
  }
  if(/同值|(?:^|[^a-z])pm\s*(?:2|10)|颗粒|顆粒|粒子|particle|am308[-_]01/.test(text)&&!/新风|新風|ventilat/.test(text))return {mode:"particle"};
  if(/为什么|為什麼|为何|為何|风险|風險|能不能|可以|能否|是否|why|can (we|i)|guard|下调|下調|降低/.test(text)&&/风|風|airflow|ventilat|调节|調節|cooling/.test(text))return {mode:"guard",method};
  if(method||/方案|试算|試算|模拟|模擬|混风|混風|mixed air|dedicated oa|新风|新風|送风|送風|增员|增員|情景|情境|[加多来來].{0,5}人|进来|進來|到场|到場|arriv|ventilat|polic(y|ies)|scenario|airflow|extra people|more people|supply/.test(text)||
    (["guard","compare"].includes(previous) && /分鐘|分钟|minute|[人位]|people/.test(text)))return {mode:"compare",method};
  if(/本周|本週|this week|本月|this month/.test(text))return null;
  if(/节电|節電|节能|節能|省电|省電|用电|用電|插座|energy|saving|power|electricity/.test(text))return {mode:"energy"};
  if(/空气|空氣|室内|室內|房间|房間|环境|環境|现在|現在|二氧化碳|co2|温度|溫度|湿度|濕度|room|indoor|temperature|humid/.test(text))return {mode:"room"};
  return null;
}
