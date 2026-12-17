import { pick } from "../i18n.js";
const L=(zh,hant,en)=>pick({zh,"zh-Hant":hant,en});
export function shortcuts(role) {
  const titles={
    investigate:L("自动调查","自動調查","Investigate now"),
    activity:L("8 人开会 60 分钟","8 人開會 60 分鐘","8 people meeting for 60 min"),
    "case-pm25":L("调查 PM₂.₅","調查 PM₂.₅","Investigate PM₂.₅"),
    "case-co2":L("调查 CO₂","調查 CO₂","Investigate CO₂"),
    "case-temperature":L("调查温度","調查溫度","Investigate temperature"),
    "case-humidity":L("调查湿度","調查濕度","Investigate humidity"),
    brief:L("整理本班交接","整理本班交接","Prepare a handover"),
    room:L("现在室内环境如何？","現在室內環境如何？","How is the room now?"),
    compare:L("比较四种新风方案","比較四種鮮風方案","Compare the four policies"),
    added:L("10 分钟后多 4 人呢？","10 分鐘後多 4 人呢？","4 more people in 10 minutes?"),
    guard:L("现在能减少新风吗？","現在能減少鮮風嗎？","Can we reduce airflow now?"),
    accuracy:L("CO₂ 预测可靠吗？","CO₂ 預測可靠嗎？","Can I trust the CO₂ forecast?"),
    energy:L("今天节电多少？","今天節電多少？","What are today's savings?"),
    events:L("近 7 天 PM₂.₅ 何时异常？","近 7 天 PM₂.₅ 何時異常？","When did PM₂.₅ change over the last 7 days?"),
    events30:L("近 30 天 PM₂.₅ 何时异常？","近 30 天 PM₂.₅ 何時異常？","When did PM₂.₅ change over the last 30 days?"),
    particle:L("核查 PM₂.₅ 与 PM₁₀","核查 PM₂.₅ 與 PM₁₀","Check PM₂.₅ and PM₁₀"),
    coil:L("减风一定省电吗？","減風一定省電嗎？","Does less airflow always save energy?"),
    research:L("这些算法用了哪些论文？","這些演算法用了哪些論文？","Which papers inform this?")
  };
  const primary=({operator:["brief","particle","guard","added"],occupant:["room","particle","added","accuracy"],
    energy:["energy","compare","added","accuracy"]})[role]||["compare","added","accuracy","brief"];
  return {titles,primary};
}
