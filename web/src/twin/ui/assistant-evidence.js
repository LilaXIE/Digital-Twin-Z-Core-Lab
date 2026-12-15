// Numerical statements and actions are always built here, from the same
// in-memory observations and calculation functions as the visible panels.
import { getLang,clockTime } from "../i18n.js";
import { explainRecentChanges } from "./forecast-errors.js";
import { auditScores } from "../../../../scripts/forecast/shadow.mjs";
import { outsideModel } from "../../../../scripts/forecast/grid.mjs";
import { partitionForecasts } from "../data/forecast-records.js";
import { forecastTrust } from "../../../../scripts/forecast/trust.mjs";
import { normalizeTrial,policyName,holdReason,energyText,loadBasis,compareFlags,coilNote,mixedUse,energyBasis } from "./policy-lab.js";
import { requestedPolicy,requestedTrial } from "../../shared/assistant-intent.js";
import { inspectWindow,joinParticles } from "../data/sensor-window.js";
import { energyPeriods } from "../data/policy-energy.js";
import { todayPlugEnergy } from "../data/plug-energy.js";
import { thresholds } from "../config/site.js";
const L=(s,t,e)=>({zh:s,"zh-Hant":t,en:e})[getLang()]||e;
const finite=Number.isFinite;
const F=(v,n=1)=>finite(v)?v.toFixed(n):"—";
const time=t=>finite(t)?clockTime(t):"—";
const stamp=t=>new Date(t+28800000).toISOString().slice(5,16).replace("T"," ")+" HKT";
const caption=m=>({co2:"CO₂",tvoc:"TVOC",pm25:"PM₂.₅",temperature:L("室温","室溫","Room temp."),humidity:L("湿度","濕度","Humidity")})[m];
const u={co2:"ppm",tvoc:"",temperature:"°C",humidity:"% RH",pm25:"µg/m³",pm10:"µg/m³"};
const digits=m=>m==="temperature"||m==="tvoc"?1:0;
const read=(m,v)=>F(v,digits(m))+" "+u[m];
const particleLabel=()=>L("核查 AM308-01","核查 AM308-01","Check AM308-01");
const trialLabel=()=>L("打开这组试算","開啟這組試算","Open this trial");
export function evidenceAnswer(request,ctx) {
  const {now,question,dataset,previous,displayed,metrics,project}=ctx;
  const mode=request.mode;
  const lines=[],cards=[],sources=[],actions=[];
  const add=(...texts)=>lines.push(...texts);
  const button=(label,kind,params={})=>actions.push({label,kind,...params});
  const particle=()=>button(particleLabel(),"sensor");
  const card=(title,value,unit,note)=>cards.push({title,value,unit,note});
  const done=(followups=[],trial)=>({text:lines.filter(Boolean).join("\n\n"),sources:sources.map(label=>({label})),cards,actions,mode,followups,trial});
  if(mode==="readonly"){
    add(L("助手只提供分析和试算。没有向任何设备发送指令。","助手只提供分析及試算。沒有向任何設備發出指令。","The assistant offers analysis and simulation only. No device commands were sent."));
    return done(["compare","guard"]);
  }
  if(mode==="research"){
    add(L("团队在 Building Simulation 论文中把占用的不确定性、环境目标和能耗放进同一段预测时域。本站第四种方案沿用这个思路，对比人数扰动和近期预测误差，每 10 分钟选取一段风量。",
      "團隊在 Building Simulation 論文中把佔用的不確定性、環境目標及能耗納入同一預測時域。本站第四種方案沿用這個思路，比較人數擾動及近期預測誤差，每 10 分鐘選取一段風量。",
      "The team's Building Simulation study combines uncertain occupancy, environmental targets and energy. Our fourth policy tests load and forecast error separately and searches in ten-minute steps."),
      L("式 (32) 的 18 °C / 60% RH 用作可调的送风假设。这里没有复现原文整套模型。实际节电仍需设备回执、实测风量和电表对照。",
      "式 (32) 的 18 °C / 60% RH 用作可調的送風假設。這裡沒有複現原文整套模型。實際節電仍需設備回執、實測風量及電錶對照。",
      "Eq. (32) supplies an adjustable 18 °C / 60% RH assumption. This is a local adaptation. Validation requires actuator logs, measured flow and metered electricity."),
      L("助手借鉴团队的空调优化智能体框架。语言模型负责选择查证步骤，数值来自本地工程计算。",
      "助手借鑑團隊的空調最佳化智能體框架。語言模型負責選擇查證步驟，數值來自本機工程計算。",
      "The team's HVAC agent framework informs the assistant. Language models select evidence tools. Site calculations supply the numbers."));
    button("Building Simulation · 2025","paper",{paper:"mpc"});
    button("ACM · 2026","paper",{paper:"agent"});
    sources.push("Zhang et al. · 2025 · pp. 1974–1975","Zhang et al. · 2026 · §2.3");
    return done(["compare","accuracy"]);
  }
  if(!dataset?.connection?.connected || dataset.kind!=="live" || ctx.replay){
    add(L("当前没有可用的现场连接，或正在回放。返回实时模式并连接 ZB202 后再核查。","目前沒有可用的現場連線，或正在重播。返回即時模式並連接 ZB202 後再核查。","No active site connection, or replay is on. Return to live ZB202 to check the readings."));
    return done(["research"]);
  }
  const pm=metrics.pm25?.value;
  const elevated=finite(pm)&&pm>thresholds.pm25.poorAbove;
  const live=m=>{
    const x=metrics[m];
    return (caption(m)||"PM₁₀")+" "+(finite(x?.value)?read(m,x.value)+" · "+time(x.at):L("暂无新读数","暫無新讀數","unavailable"));
  };
  if(mode==="accuracy"){
    const m=request.metric||"co2",lead=request.lead||60;
    const r=forecastTrust(dataset.forecast,m,lead,now,true);
    sources.push("ZB202 · "+caption(m)+" · "+lead+" min");
    if(r.status==="out-of-range"){
      add(caption(m)+" "+read(m,r.current)+" · "+L("读数已越出模型范围。不能把限幅后的低值解释为将要好转。","讀數已超出模型範圍。不能把限幅後的較低值解讀為將會好轉。","Reading outside the model range. A capped output is not evidence of recovery."));
      if(m==="pm25")particle();
    } else if(!r.usable) {
      add(caption(m)+" · "+lead+" min · "+L("目前没有能核对发布时间与有效期的预测。","目前沒有可核對發佈時間及有效期的預測。","No verifiable, current forecast at this lead."));
    } else {
      add(caption(m)+" · "+stamp(Date.parse(r.targetAt))+" · "+L("距目标约","距目標約","About")+" "+F(r.remainingMinutes,0)+" min");
      card(L("预测起点","預測起點","Observed"),F(r.current,digits(m)),u[m],time(Date.parse(r.originAt))+" HKT");
      card(L("模型预测","模型預測","Forecast"),F(r.predicted,1),u[m],finite(r.low80)&&finite(r.high80)?"80% · "+F(r.low80)+"–"+F(r.high80):"");
      if(r.status==="degraded")add(L("输入质量受限，预测仅供参考。","輸入品質受限，預測只供參考。","Input quality is degraded."));
      const score=r.replay??r.backtest;
      if(score?.samples>0 && finite(score.mae)&&finite(score.persistenceMae)){
        const better=score.mae<score.persistenceMae;
        add((r.replay?L("近 7 天重算","近 7 天重算","7-day replay"):L("历史回测","歷史回測","Historical backtest"))+
          " · n = "+score.samples+" · MAE "+F(score.mae,2)+" "+u[m]+" / "+L("沿用现值","沿用現值","persistence")+" "+F(score.persistenceMae,2)+" "+u[m]+"\n"+
          (better?L("这批样本中模型平均误差较低。","這批樣本中模型平均誤差較低。","Lower model error on this sample."):
            L("这批样本中模型没有优于沿用现值。","這批樣本中模型未優於沿用現值。","The model did not beat persistence on this sample."))+
          L("这是重算结果。","這是重算結果。"," Historical estimate."));
      } else add(L("配对样本不足，暂不能判断是否优于沿用现值。","配對樣本不足，暫時無法判斷是否優於沿用現值。","Insufficient pairs to assess improvement over persistence."));
    }
    const ledger=ctx.history?.get(m+"/"+lead);
    if(ledger?.status==="ready"){
      const {paired,pending,waiting}=partitionForecasts(ledger.rows,now);
      const evidence=auditScores(paired,m);
      const s=evidence.all;
      const caption=ledger.persistent?L("本浏览器实发","此瀏覽器實發","Issued · this browser"):L("本页实发","此頁實發","Issued · this page");
      sources.push(caption+" · "+L("同版","同版","Same model"));
      if(s.samples && finite(s.mae) && finite(s.persistenceMae)){
        add(caption+" · n = "+s.samples+" · MAE "+F(s.mae,2)+" "+u[m]+" / "+L("沿用现值","沿用現值","persistence")+" "+F(s.persistenceMae,2)+" "+u[m]+"\n"+
        (s.mae>=s.persistenceMae?L("这批实发没有胜过沿用现值。","這批實發未勝過沿用現值。","These forecasts did not beat persistence. "):L("这批实发的平均误差较低。","這批實發的平均誤差較低。","These forecasts had lower average error. "))+
        (evidence.verdict==="insufficient"?L("样本还不足以确认长期表现。","樣本尚不足以確認長期表現。","More evidence is needed."):""));
        add(explainRecentChanges(paired));
        if(m==="pm25"&&paired.some(p=>outsideModel(m,p.base)))add(L("包含起点超出范围的限幅样本。","包括起點超出範圍的限幅樣本。","Includes out-of-range inputs with capped outputs."));
      }else add(caption+" · "+L("尚无到期配对","暫無到期配對","No outcomes paired")+" · "+L("等待","等候","Pending")+" "+(pending.length+waiting.length));
      button(L("核对已发预报","核對已發預報","Verify issued forecasts"),"forecast",{metric:m,lead,proof:"issued"});
    }
    button(L("查看预测证据","查看預測證據","Review forecasts"),"forecast",{metric:m,lead});
    return done([...(m==="tvoc"?[]:["case-"+m]),"compare","research"]);
  }
  if(mode==="particle"){
    const h=dataset.sensorHistory;
    const archive=h?.deviceId==="AM308-01"&&!h.loading&&!h.error&&Number.isInteger(h.hours)&&h.hours>0&&h.hours<=24&&
      h.asOf<=now+60000&&h.asOf>=now-15*60000&&h.trends;
    const source=archive || dataset.snapshots?.get("AM308-01")?.trends;
    const inspect=key=>inspectWindow(source,key,archive?h.asOf-h.hours*3600000:now-86400000,archive?h.asOf:now);
    const report=joinParticles(inspect("pm25"),inspect("pm10"));
    const paired=report.rows.filter(r=>finite(r.pm25?.v)&&finite(r.pm10?.v));
    add(live("pm25")+"\n"+live("pm10"));
    if(report.pairs) {
      add(stamp(paired[0].t)+" – "+stamp(paired.at(-1).t)+" · "+
        (archive?Math.ceil(h.hours*3600/600)+" s · "+L("窗口末值配对","窗口末值配對","Binned last values"):L("已加载的同刻配对","已載入的同刻配對","Loaded time-matched pairs"))+" "+report.pairs);
      card(L("同值","同值","Equal"),report.equal,"/ "+report.pairs,L("不同读数","不同讀數","Distinct levels")+" "+report.equalLevels);
      card("PM₂.₅ > PM₁₀",report.reversed,"/ "+report.pairs,"AM308-01");
    } else add(L("已加载记录中没有同一时刻的有效配对。","已載入記錄中沒有同一時刻的有效配對。","No valid time-matched pairs in the loaded sample."));
    add(L("两个粒径通道来自同一台仪器。同值不能证明故障，也不能相互独立验证。先对照原始通道、时间戳和另一台仪器，再判断来源。",
      "兩個粒徑通道來自同一台儀器。同值不能證明故障，也無法互相獨立驗證。先比對原始通道、時間及另一台儀器，再判斷來源。",
      "Both sizes come from one instrument. Matching values alone cannot confirm a fault or independently corroborate it. Check channels and timestamps against a second instrument."));
    sources.push("AM308-01 · "+(archive?L("设备历史","設備歷史","device history"):L("当前缓存","目前快取","loaded sample")));
    particle();
    button(L("查看发生时段","查看發生時段","Inspect timing"),"diagnostic",{metric:"pm25"});
    return done(["case-pm25","events30","guard"]);
  }
  if(mode==="energy"){
    const metered=todayPlugEnergy(dataset.roomHistory,now);
    const rec=dataset.recommendation;
    const generated=Date.parse(rec?.generatedAt);
    const saved=energyPeriods(rec,now).today?rec.energy?.savedTodayKwhElectric:null;
    add(L("今日累计 · 插座电表和新风估算属于两种用电，不能相减来核证节电。","今日累計 · 插座電錶與新風估算分屬兩種用電，無法相減以核證節電。","Today · Plug loads and ventilation estimates represent different end uses. Their difference cannot verify savings."));
    add(L("历史建议按室外至室内正焓差估算。本次试算单独计算，两者不可相加。","歷史建議按室外至室內正焓差估算。本次試算獨立計算，兩者不可相加。","Historical estimates use outdoor-to-room enthalpy. Trial calculations are separate. Do not add them."));
    card(L("插座已测","插座已測","Metered plugs"),F(metered?.kWh,2),"kWh",metered?L("完整时间窗","完整時間窗","Complete bins")+" "+metered.valid+"/"+metered.expected:L("覆盖不足","覆蓋不足","Low coverage"));
    card(L("新风估算节电","新風估算節電","Est. savings"),F(saved,3),"kWh",finite(saved)?time(generated)+" HKT":L("暂无记录","暫無記錄","Unavailable"));
    sources.push("WS523 × 4","ZB202 · "+L("历史建议","歷史建議","issued policies"));
    button(L("查看用电","查看用電","Review energy"),"energy");
    button(L("核对节电依据","核對節電依據","Check baseline"),"savings");
    return done(["coil","compare","guard"]);
  }
  if(mode==="room"||mode==="brief"){
    add(stamp(now)+" · ZB202\n"+["co2","temperature","humidity","pm25"].map(live).join("\n"));
    const missing=["co2","temperature","humidity","pm25"].filter(m=>!finite(metrics[m]?.value));
    if(elevated||!finite(pm)){
      add(L("优先核实 AM308-01。单点颗粒物尚未交叉验证，不能仅按 CO₂ 读数下调新风。","優先核實 AM308-01。單點顆粒物未經交叉驗證，不能只憑 CO₂ 讀數調低鮮風。","Check AM308-01 first. Particle data lack independent verification. CO₂ alone cannot justify reducing airflow."));
      particle();
    }
    {
      const checks=["temperature","humidity"].filter(m=>finite(metrics[m]?.value)).filter(m=>{
        const [lo,hi]=thresholds[m].comfort;
        return metrics[m].value<lo||metrics[m].value>hi;
      });
      if(metrics.co2?.value>=thresholds.co2.goodBelow)checks.push("co2");
      if(finite(pm)&&pm>thresholds.pm25.goodAtMost&&!elevated)checks.push("pm25");
      if(checks.length)add(L("复核超出项目参考带的读数","覆核超出項目參考帶的讀數","Check readings outside project references")+" · "+checks.map(caption).join(" / "));
      else if(!missing.length&&!elevated)add(L("这些时点读数在项目筛查范围内。持续表现需结合历史。","這些時點讀數在項目篩查範圍內。持續表現需結合歷史。","These spot readings are within project screening bands. Check history for persistence."));
    }
    if(missing.length)add(L("缺测或过期","缺測或過期","Missing or stale")+" · "+missing.map(caption).join(" / "));
    if(mode==="brief"){
      const row=project({}).scenarios.find(r=>r.method==="hybrid");
      add(row ? L("到期复核","到期覆核","Check when due")+" · "+
        time(row.path.at(-1).t)+" HKT · "+L("新风试算的 CO₂ 峰值","鮮風試算的 CO₂ 峰值","Trial CO₂ peak")+" "+F(row.peak,0)+" ppm\n"+
          (row.holds.length?row.holds.map(r=>holdReason(r,row)).join(" · "):L("请核对到期读数及实际风量。","請核對到期讀數及實際風量。","Check readings and actual flow when due.")):
        L("没有可用的新风试算，交接时核对机组时段和数据连接。","沒有可用的鮮風試算，交接時核對機組時段及資料連線。","No active ventilation trial. Verify AHU hours and the data link."));
      button(L("保存交接摘要","儲存交接摘要","Save handover"),"note");
    }
    sources.push("ZB202 · "+L("近期有效读数","近期有效讀數","recent readings"));
    button(L("进入诊断","進入診斷","Open diagnostics"),"diagnostic",{metric:elevated?"pm25":"co2"});
    return done(elevated?["events","accuracy","compare"]:["accuracy","compare"]);
  }
  // Trial tools only accept bounded, explicit user parameters. The model has
  // no channel to choose an arbitrary attendance, supply state or output.
  const prior=previous?.trial||displayed;
  const options=requestedTrial(question,!!prior);
  if(!options || (options.arrival>0 && !(options.extraPeople??prior?.extraPeople))){
    add(L("可试算临时增加 2、4 或 6 人，在现在或 10、20、30 分钟后到达。送风假设可选 16、18、20 °C 和 60%、75%、90% RH。请指定其中一组。",
      "可試算臨時增加 2、4 或 6 人，現在或 10、20、30 分鐘後抵達。送風假設可選 16、18、20 °C 與 60%、75%、90% RH。請指定其中一組。",
      "Choose 2, 4 or 6 added people arriving now or in 10, 20 or 30 minutes. Supply options are 16, 18 or 20 °C and 60%, 75% or 90% RH."));
    return done(["added","compare"]);
  }
  const trial=normalizeTrial({...prior,...options});
  // The issued plan is an immutable flow trajectory, suitable for comparing
  // the same outdoor-air volumes under both physical interpretations.
  if(mode==="coil")trial.system="mixed";
  const method=requestedPolicy(question)||request.method||(mode==="coil"?"planned":prior?.method)||"hybrid";
  const {scenarios:rows,rec,syncing}=project(trial);
  const row=rows.find(r=>r.method===method);
  if(!row){
    add(rec?.ahu?.running===false?L("当前机组处于计划停机时段，没有运行期新风试算。","目前機組處於計劃停機時段，沒有運行期鮮風試算。","The AHU is scheduled off. No operating trial is available."):
      L("缺少该方案有效的运行数据。请检查数据时间、占用轨迹和风量计划。","缺少此方案有效的運行資料。請檢查資料時間、佔用軌跡及風量計劃。","No valid trial for that policy. Check issue times, occupancy and the airflow schedule."));
    return done(["room","accuracy"]);
  }
  const assumption=trial.extraPeople?"+"+trial.extraPeople+" "+L("人","人","people")+" · +"+trial.arrival+" min":L("原等效负荷","原等效負荷","Original load");
  add(assumption+" · "+trial.temperatureC+" °C / "+trial.humidityPct+"% RH · "+time(row.path[0].t)+"–"+time(row.path.at(-1).t)+" HKT");
  if(trial.extraPeople && finite(row.projection?.arrivalAt))add(L("按提问时刻推算，预计到达","按提問時間推算，預計抵達","Assumed arrival based on review time")+" "+time(row.projection.arrivalAt)+" HKT");
  if(row.holds.length)add(row.holds.map(k=>holdReason(k,row)).join(" · "));
  if(row.holds.includes("arrivalOutside"))return done(["compare","room"]);
  add(loadBasis(rec));
  if(row.mixed)add(L("ZB202 混风 · 总送风量和状态不变。","ZB202 混風 · 總送風量及狀態不變。","ZB202 mixed air · supply flow and state held constant. ")+coilNote(row.mixed));
  if(mode==="coil"){
    const r=row.mixed;
    if(!r?.available||!finite(row.dedicatedDelta)){
      add(holdReason("mixedMissing"));
      return done(["room","research"]);
    }
    add(energyBasis(row));
    add(policyName(method)+" · "+F(row.volume,1)+" m³ / "+L("定风量","定風量","fixed")+" "+F(rows[0].volume,1)+" m³\n"+
      L("同一段风量与同一室外条件。正值代表比定风量多用电，负值代表少用电。","同一段風量及室外條件。正值為較定風量多用電，負值為少用電。","Same flows and outdoor inputs. Positive means more electricity vs fixed, negative means less."));
    card(L("混风盘管","混風盤管","Mixed coil"),mixedUse(r),"kWh","AHU-LG1-10");
    card(L("独立新风假设","獨立鮮風假設","Dedicated OA"),mixedUse({nominal:{low:row.dedicatedDelta,high:row.dedicatedDelta}}),"kWh",L("仅作对照","僅供對照","Sensitivity"));
    add(L("混风机组用新风替代回风，室内预测作为回风代理。独立新风模型把室外空气单独处理到送风状态。两者不能相加，现场缺少新风量和盘管用电实测。",
      "混風機組以鮮風替代回風，室內預測作回風代理。獨立鮮風把室外空氣單獨處理至送風狀態。兩者不可相加，現場缺少鮮風量及盤管用電實測。",
      "Mixed air replaces return air, approximated by room forecasts. Dedicated outdoor air is conditioned separately. These alternatives are not additive. Outdoor flow and coil electricity are unmetered."));
    if(r.range)add(L("混风变化边界","混風變化邊界","Mixed coil change bounds")+" · "+mixedUse({nominal:r.range})+" kWh");
    sources.push("ZB202 · "+stamp(row.path[0].t),"AHU-LG1-10 · "+L("条件试算","條件試算","Sensitivity"));
    button(trialLabel(),"trial",{trial,method});
    return done(["guard","research"],{...trial,method});
  }
  if(mode==="guard"){
    const checks=row.holds.includes("particle")||row.holds.includes("particleMissing");
    add(checks?L("暂不能根据节电试算决定降低新风。先确认颗粒物读数和过滤情况，CO₂ 质量平衡无法判断颗粒物来源。",
      "暫時不能根據節電試算決定調低鮮風。先確認顆粒物讀數及過濾情況，CO₂ 質量平衡無法判斷顆粒物來源。",
      "The trial cannot justify reducing airflow. Verify particles and filtration first. CO₂ balance cannot establish particle sources."):
      L("还需核对实际风量、送风状态和设备回执。试算不会下发控制指令。","還需核對實際風量、送風狀態和設備回執。試算不會發出控制指令。","Verify actual airflow, supply conditions and actuator logs. No commands are issued."));
    card(L("扰动峰值","擾動峰值","Stress peak"),F(row.stressPeak,0),"ppm",L("限值","限值","Limit")+" "+row.limitPpm);
    card(L("舒适风险","舒適風險","Thermal risk"),F(row.comfort?.riskMinutes,0),"min",row.climate.band.join("–")+" °C · "+row.climate.hBand.join("–")+"% RH");
    if(checks)particle();
  } else {
    const columns=row.mixed?L("方案 · CO₂ 峰值 · 相对定风量的盘管用电变化（正为增加）","方案 · CO₂ 峰值 · 相對定風量的盤管用電變化（正為增加）","Policy · Peak CO₂ · Coil change vs fixed (+ = more)"):L("方案 · CO₂ 峰值 · 新风冷却用电","方案 · CO₂ 峰值 · 鮮風冷卻用電","Policy · Peak CO₂ · Cooling electricity");
    add(columns+"\n"+
      rows.map(r=>policyName(r.method)+" · "+F(r.peak,0)+" ppm · "+(row.mixed?mixedUse(r.mixed):F(r.electricKwh,3))+" kWh · "+compareFlags(r)).join("\n"));
  }
  if(mode==="compare"){
    const lowest=rows.filter(r=>finite(r.electricKwh)).sort((a,b)=>a.electricKwh-b.electricKwh)[0];
    const constraints=lowest?.holds.filter(h=>!lowest.climate.reasons.includes(h))||[];
    if(lowest&&constraints.length&&rows.some(r=>r.electricKwh>lowest.electricKwh+.0005)) {
      add(policyName(lowest.method)+" · "+L("冷却用电估算最低，仍需核查","冷卻用電估算最低，仍需核查","Lowest estimated cooling, but check")+" "+constraints.map(h=>holdReason(h,lowest)).join(" / "));
    }
    if(trial.extraPeople>0) {
      const base=project({...trial,extraPeople:0,arrival:0}).scenarios.find(item=>item.method===row.method);
      if(base)add(policyName(method)+" · "+L("增员前后峰值","增員前後峰值","Peak before and after arrivals")+" "+
        F(base.peak,0)+" → "+F(row.peak,0)+" ppm · "+F(base.volume,0)+" → "+F(row.volume,0)+" m³");
    }
  }
  add(policyName(method)+" · "+F(row.first)+" L/s · "+energyText(row)+"\n"+
    L("相对定风量的试算。没有执行记录或实测节电证明。","相對定風量的試算。沒有執行紀錄或實測節電證據。","Trial vs fixed flow. Execution and savings are unverified."));
  if(syncing)add(L("新一轮尚在配对，沿用上轮完整数据。","新一輪仍在配對，沿用上輪完整資料。","Showing the last complete cycle while new inputs arrive."));
  sources.push("ZB202 · "+stamp(row.path[0].t));
  if(row.climate.weatherTime)sources.push((row.climate.weatherSource==="hko"?"HKO":"Outdoor")+" · "+time(row.climate.weatherTime));
  button(trialLabel(),"trial",{trial,method});
  return done(mode==="guard"?["investigate","compare","coil"]:["guard","coil","accuracy"],{...trial,method});
}
