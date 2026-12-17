// Activity planning is prospective and always uses the total group size.
// The model may choose this tool, but its parameters never come from a model.
// Returns null for another tool, or {intent, locked, issue?}. Partial intents
// let the assistant ask for one missing field, without storing the conversation.
const peopleRe=/(\d+(?:\.\d+)?)\s*(?:(?:个|個|名|位)?\s*(?:人|同事|同学|同學|客人|客户|客戶|学生|學生|people\b|persons?\b|participants?\b|attendees?\b|occupants?\b|guests?\b|colleagues?\b|students?\b|clients?\b)|位)/g;
const lengthRe=/(\d+(?:\.\d+)?)\s*[- ]?\s*(?:个|個)?\s*(小时|小時|分[钟鐘]|min(?:ute)?s?\b|h(?:ou)?rs?\b|h\b)/g;
const meeting=/开会|開會|会议(?!室)|會議(?!室)|讨论|討論|评审|評審|活动|活動|研讨|研討|\b(?:meetings?(?! room)|workshop|seminar|discussion|session|convene)\b/;
const reading=/预读|預讀|(?:提前|会前|會前).{0,12}(?:阅读|閱讀|读完|讀完|看材料|看资料|看資料)|异步|異步|pre[- ]?read|asynchron|\basync\b|read in advance/;
const permission=/可(?!能)|愿意|願意|同意|接受|允许|允許|\b(?:allow\w*|can|accept\w*|ok(?:ay)?|willing|fine)\b/;
const locked=/全程|不能|不可|不想|不愿|不願|不要|不允[许許]|不接受|不同意|不提前|禁止|拒绝|拒絕|不拆|不分|无需|無需|必须都?在场|必須都?在場|\b(?:full (?:duration|time)|entire (?:time|meeting)|no|never|not|cannot|can['’]t|must (?:all )?(?:stay|attend)|without|don['’]t)\b/;
const change=/改为|改為|改成|换成|換成|如果|那|呢|变成|變成|\b(?:instead|change|what if|how about|make it)\b/;
const otherTime=/昨天|昨日|过去|過去|上周|上週|[上下]个?[星期周]|下週|周[一二三四五六日]|週[一二三四五六日]|星期|下月|后天|後天|刚才|剛才|现在|現在|历史|歷史|\b(?:yesterday|last|ago|now|next week|tonight|history|pst|pdt|utc|gmt|cet|est|edt|jst|bst|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\b/;
const morePeople=/[增多加减減+]\s*(?:来|來)?\s*\d+\s*(?:个|個|位)?\s*人|\b(?:more|extra|additional|fewer) people|(?:分[钟鐘]|小[时時])以?[后後]|\b(?:arriv\w*|in \d+ (?:min|hour)\w*)\b/;
const days=86400000, hkt=8*3600000;

// A bare clock is today in Hong Kong. Do not round, roll a past time to
// tomorrow, or quietly use the next eligible slot for an unsupported date.
function clock(text,now,pendingDay,priorStart){
  if(/[点點时時]\s*(?:一|三|[13])刻/.test(text))return null;
  // In “两点8人60分钟” the 8 starts a group, not the minute field.
  text=text.replace(/([点點时時])\s*(?=\d+\s*(?:人|位|名|个|個|小[时時]|分[钟鐘]|people\b|minutes?\b))/g,"$1,");
  const date=/\b\d{4}-\d{2}-\d{2}\b|今天|今日|明天|明日|\b(?:today|tomorrow)\b/g;
  const time=/(\d{1,2})\s*(?:[:点點時时]\s*(半|\d{1,2})?|(?=am\b|pm\b))\s*(am\b|pm\b)?/g;
  const period=/下午|早上|上午|晚上|中午|\b(?:morning|afternoon|evening)\b/g;
  const dates=text.match(date)||[], clocks=[...text.matchAll(time)], periods=text.match(period)||[];
  if(otherTime.test(text)||dates.length>1||clocks.length>1||periods.length>1)return null;
  let midnight=Math.floor((now+hkt)/days)*days-hkt;
  if(!dates.length&&clocks.length&&Number.isSafeInteger(priorStart))midnight=Math.floor((priorStart+hkt)/days)*days-hkt;
  if(!dates.length&&Number.isSafeInteger(pendingDay))midnight=pendingDay;
  if(/明天|明日|tomorrow/.test(dates[0]))midnight+=days;
  else if(/^\d/.test(dates[0])){
    midnight=Date.parse(dates[0]+"T00:00:00+08:00");
    if(!Number.isFinite(midnight)||new Date(midnight+hkt).toISOString().slice(0,10)!==dates[0])return null;
  }
  if(!clocks.length)return dates.length||periods.length||pendingDay?{text:text.replace(date,""),pendingDay:midnight}:{text};
  const [raw,hh,mm,ampm]=clocks[0];
  let h=Number(hh);
  const m=mm==="半"?30:Number(mm||0);
  const pm=/下午|晚上|中午|pm|afternoon|evening/.test(ampm||periods[0]);
  if(h>23||![0,30].includes(m)||(/:/.test(raw)&&mm?.length!==2)||
    (ampm&&periods.length)||(ampm&&(h<1||h>12))||(periods.length&&h>12&&!pm))return null;
  if((ampm||periods.length)&&h<=12)h=h%12+(pm?12:0);
  const start=midnight+(h*60+m)*60000;
  return start>now?{start,text:text.replace(date,"").replace(raw,"")}:null;
}

export function readActivity(input,previous,now=Date.now(),planned=false){
  const prior=previous?.intent;
  // A time comparison inherits the last resolved task, never any new
  // numbers or permission. A question alone cannot move the active plan.
  if(Number.isSafeInteger(prior?.start)&&prior.start>now&&
    /^(?:(?:还|還)?有(?:没有|沒有)?(?:别的|別的|其他|其它)(?:时间|時間|时段|時段)(?:吗|嗎|呢)?|(?:比较|比較|换|換)(?:一下|个|個)?(?:其他|其它|别的|別的)?(?:时段|時段|时间|時間)|(?:any |compare )?(?:other|alternative) (?:times?|slots?))[?？!！。.]?$/.test(input.trim())){
    return {intent:{...prior},locked:!!previous.locked,compare:true};
  }
  // A single assent applies only to the one amount explicitly offered in
  // the immediately preceding answer. Rejecting a larger split keeps the
  // previously accepted allowance and stops repeated suggestions.
  if(prior&&!previous.locked&&[15,30].includes(previous.askFlex)&&
    previous.askFlex>prior.flex&&previous.askFlex<=prior.duration-30){
    const q=input.trim().replace(/[。.!！]+$/,"");
    if(/^(?:可以|好|好的|行|同意|愿意|願意|yes(?: please)?|ok(?:ay)?|agree)$/.test(q))
      return {intent:{...prior,flex:previous.askFlex},locked:false};
    if(/^(?:不|不可以|不用|不用了|不愿意|不願意|不同意|no(?: thanks)?)$/.test(q))
      return {intent:{...prior},locked:true};
  }
  if(/^\s*\d+\s*$/.test(input)){
    if(previous?.issue==="needPeople")input+="人";
    if(previous?.issue==="needDuration")input+="分钟";
  }
  const text=input.replace(/\bforty[- ](?:five|5)\b/g,"45").replace(/\ban? hour\b/g,"1 hour")
    .replace(/1[个個](?=会议|會議|活动|活動)/g,"")
    .replace(/zb[- ]?202|co\s*2/g," ")
    .replace(/半小时|半小時/g,"30分钟");
  const explicit=meeting.test(text)||reading.test(text);
  const heads=[...text.matchAll(peopleRe)];
  const spans=[...text.matchAll(lengthRe)];
  const correction=prior&&(/\d\s*(?:[:点點]|am\b|pm\b)/.test(text)||
    ((heads.length||spans.length||locked.test(text)||change.test(text))&&
    (change.test(text)||reading.test(text)||locked.test(text)||/^[\d\s]+(?:人|分钟|分鐘|people|min|hour)/.test(text))));
  const isGroup=!!heads.length&&!!spans.length&&!morePeople.test(text);
  if(!explicit&&!isGroup&&!correction&&!planned)return null;
  const reject=issue=>({issue});
  if(/预订|預訂|预定|預定|预约|預約|訂房|订房|\b(?:book|reserve|cancel)\b/.test(text))return reject("booking");
  if(morePeople.test(text)||heads.length>1||spans.length>2||
    /\d\s*(?:~|至|到|或|–|or)\s*\d|(?:^|[^\d])[-+]\s*\d/.test(text))return reject("scope");
  const usePrevious=!!prior&&(!heads.length||!spans.length)&&(!explicit||correction||reading.test(text));
  const timing=clock(text,now,usePrevious?previous.pendingDay:null,usePrevious?prior.start:null);
  if(!timing)return reject("time");
  // Unknown numbers, e.g. an explicit CO2 limit, room number, split count
  // or a second time, cannot be silently converted to a standard scenario.
  if(/\d/.test(timing.text.replace(peopleRe,"").replace(lengthRe,"")))return reject("scope");
  const intent=usePrevious?{...prior}:{flex:0};
  if(timing.start)intent.start=timing.start;
  if(heads.length)intent.people=Number(heads[0][1]);
  const deny=locked.test(text);
  const split=reading.test(text);
  // Tie permission to the specific minutes next to the reading phrase.
  // A question like "what if we can't split?" always keeps everyone together.
  if(split){
    if(!deny&&(!permission.test(text)||/是否|能否|可不可以|能不能|不确定|不確定|\b(?:maybe|uncertain|unsure|can (?:we|i))\b/.test(text)))return reject("flex");
    const candidate=spans.filter(m=>{
      if(!/^(15|30)$/.test(m[1])||!/^分|min/.test(m[2]))return false;
      const delimiter=/[,.，。;；!?！？\d]/;
      return reading.test(text.slice(0,m.index).split(delimiter).at(-1)+" "+text.slice(m.index+m[0].length).split(delimiter)[0]);
    });
    if(candidate.length>1)return reject("scope");
    if(!candidate.length&&!deny)return reject("flex");
    if(candidate.length&&(!deny||spans.length>1||!heads.length)){
      const [m]=candidate;
      spans.splice(spans.indexOf(m),1);
      if(!deny)intent.flex=Number(m[1]);
    }
  }
  if(deny)intent.flex=0;
  if(spans.length>1)return reject("scope");
  if(spans.length){
    const [,n,u]=spans[0];
    intent.duration=Number(n)*(/^(小|h)/.test(u)?60:1);
  }
  if(intent.people!==undefined&&(!Number.isInteger(intent.people)||intent.people<1||intent.people>10))return reject("people");
  if(intent.duration!==undefined&&![30,45,60].includes(intent.duration))return reject("duration");
  if(intent.duration&&intent.flex>intent.duration-30)return reject("flex");
  const issue=timing.pendingDay?"needTime":!intent.people?"needPeople":!intent.duration?"needDuration":undefined;
  return {intent,locked:deny||!!(usePrevious&&previous.locked&&!split),...(issue?{issue}:{}),
    ...(timing.pendingDay?{pendingDay:timing.pendingDay}:{})};
}
