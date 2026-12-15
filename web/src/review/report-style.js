import { plotStyles } from "./report-chart.js";

// Tables reflow to two labelled columns in a narrow preview. Keep the real
// column headings for assistive technology, printing and wide screens.
function mobileLabels(sampled, columns) {
  return Object.entries(columns).filter(([key]) => !sampled || key !== "parts")
    .map(([key, headers]) => headers.slice(1).map((label, i) =>
      `.${key} td:nth-child(${i + 2}):before{content:"${label}"}`
    ).join("")).join("\n");
}

export const reportStyles = (sampled, columns) => `
*{box-sizing:border-box}
:root{--accent:#006d61;--muted:#52686f;--line:#d8e6e5;--ink:#152f35}
body{margin:0;background:#e9f0f0;color:var(--ink);font:14px/1.58 -apple-system,BlinkMacSystemFont,"Segoe UI","Noto Sans SC","PingFang SC","Microsoft YaHei",system-ui,sans-serif;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.sheet{width:min(100%,210mm);margin:18px auto;padding:clamp(18px,5vw,13mm);background:#fff;border-radius:18px;box-shadow:0 7px 28px #1438360d}
header,.brand,.line,h2,.tag,footer{display:flex;align-items:center;gap:10px}
header,h2,.line,footer{justify-content:space-between}
header{border-bottom:1px solid var(--line);padding-bottom:12px}
.brand{font-size:18px;font-weight:650;letter-spacing:-.3px;white-space:nowrap}
.brand small{font-size:13px;padding-left:10px;border-left:1px solid var(--line)}
.source{font-size:12px;text-align:right;color:var(--muted);line-height:1.55}
.source b{font-weight:550}
h1,h2,h3,p{margin:0}
h1{font-size:25px;line-height:1.35;margin:20px 0 4px;letter-spacing:-.45px}
h2{font-size:16px;margin:20px 0 7px;break-after:avoid}
h3{font-size:14.5px}
p+p{margin-top:4px}
small,.fine,footer,th{color:var(--muted);font-size:12px;font-weight:400;letter-spacing:0}
.summary,.energy{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}
.summary{margin:16px 0 0;padding:15px 18px;background:#ecf8f5;border-radius:12px;border:1px solid #c7e7df}
.summary strong,.energy strong{display:block;color:var(--accent);font-size:21px;font-weight:600;line-height:1.45}
.energy{margin:5px 0 9px;padding:10px 0;border-block:1px solid var(--line)}
.energy strong{font-size:17px}
.priority{margin:15px 0 4px;padding:4px 0 4px 13px;border-left:3px solid var(--accent)}
.priority h2{color:var(--accent);margin:0 0 3px;justify-content:space-between;flex-wrap:wrap;gap:3px 10px}
.tail{margin:2px 0 5px}
.tail strong{margin-right:8px;font-size:15px}
.tail p+p{margin-top:0}
.priority.warn{border-color:#b75e17}
.priority.warn h2,.gap{color:#954106}
table{width:100%;border-collapse:collapse;font-size:13px}
th,td{padding:6px 4px;text-align:right;border-bottom:1px solid var(--line);white-space:nowrap}
th{background:#f2f7f7;white-space:normal;overflow-wrap:normal}
:lang(en) th{line-height:1.3}
:lang(en) .summary small,:lang(en) .energy small{display:block;line-height:1.35}
:lang(en) .source{max-width:64%}
th:first-child,td:first-child{text-align:left;padding-left:6px;white-space:normal}
td:first-child{font-weight:600}
td:last-child,th:last-child{padding-right:6px}
.numbers{overflow-x:auto}
.trace{break-inside:avoid}
.trace td{font-size:12px}
.trace td small{display:block;font-size:11px}
.trace td:nth-child(2),.trace td:last-child{white-space:normal;overflow-wrap:normal}
.trace details{margin-top:6px;color:var(--muted);font-size:12px}
.trace summary{cursor:pointer;width:fit-content;font-weight:550}
.trace ol{padding-left:23px;margin:6px 0 0}
.trace li+li{margin-top:5px}
.trace strong{color:var(--ink)}
.method,.notes{margin-top:9px}
.method p,.scope,.caption{font-size:12.5px;line-height:1.6;color:#42585d}
.scope{padding:10px 13px;border-radius:10px;background:#f2f7f6}
.scope p{display:grid;grid-template-columns:minmax(105px,28%) 1fr;gap:12px}
.scope span{color:var(--muted)}
.entry,.energy,.method,.scope,.plug,tr,.priority,.summary{break-inside:avoid}
.entry{padding:14px 0;border-top:1px solid var(--line)}
.entry .line{margin-bottom:5px}
.tag{font-size:12px;color:var(--accent);padding:3px 10px;background:#e5f7f3;border-radius:15px;white-space:nowrap}
b,.n{color:var(--accent)}
.n{margin-right:10px}
.note{margin-top:6px;border-left:2px solid #40ac99;padding:4px 9px;background:#f2f7f6;white-space:pre-wrap}
footer{margin-top:20px;border-top:1px solid var(--line);padding-top:9px;break-inside:avoid}
footer b{white-space:nowrap}
@media screen and (max-width:680px){
 .sheet{margin:0 auto 10px;border-radius:0;box-shadow:none}h1{font-size:21px}
 .summary,.energy{gap:8px;grid-template-columns:1fr}
 header{display:grid;gap:6px}.source{text-align:left}:lang(en) .source{max-width:none}.scope p{display:block}.scope span{display:block}
 .summary div,.energy div{display:flex;align-items:center;justify-content:space-between;gap:10px}
 .summary strong,.energy strong{font-size:16px}.numbers{overflow:visible}h2,.line{flex-wrap:wrap;gap:3px 8px}
 table,tbody{display:block}thead{position:absolute;clip-path:inset(50%);height:1px;width:1px;overflow:hidden}
 tr{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px 12px;border-top:1px solid var(--line);padding:8px 0}
 td,td:first-child,td:last-child{display:block;border:0;text-align:left;padding:0;white-space:normal}
 td:first-child,td[colspan]{grid-column:1/-1}
 td:first-child{color:var(--accent);font-size:14px}
 .trace td{font-size:13px;white-space:normal}.trace td:first-child{font-size:14px}
 .signals td:nth-child(2){grid-column:1/-1}
 td:before{display:block;font-size:11.5px;color:var(--muted)}
 ${mobileLabels(sampled, columns)}
 .paired td[colspan]:before{content:none}
}
@page{size:A4;margin:12mm 14mm}
@media print{
 body{background:white;font-size:9.5pt;line-height:1.45;print-color-adjust:exact;-webkit-print-color-adjust:exact}
 .sheet{padding:0;width:100%;margin:0;border-radius:0;box-shadow:none}
 .sheet+.sheet{break-before:page}
 .numbers{overflow:visible}
 h1{font-size:17pt;margin-top:12px}h2{font-size:11.5pt;margin-top:12px}h3{font-size:10.5pt}
 .summary{margin-top:11px;padding:8px 12px}.priority{margin-top:11px}.scope{padding:7px 10px}
 .method p,.scope,.caption{font-size:8.5pt}
 th,td{padding:4px 3px}footer{margin-top:12px}.energy{padding:6px 0}
 table,.tag{font-size:9pt}small,.fine,footer,th,.source{font-size:8.5pt}
 .entry{padding:10px 0}.note{orphans:2;widows:2}
 .tail{margin:1px 0 3px}.tail strong{font-size:10.5pt}
 :lang(en) .entry{padding:8px 0}
 :lang(en) .fine,:lang(en) .method p{line-height:1.4}
 :lang(en) th,:lang(en) td{padding:3.5px 3px}
 .sheet:first-child :is(td,th),.sheet:has(.paired) :is(td,th){padding-block:3px}
 .sheet:has(.paired) h2{margin-top:9px}
 .sheet:has(.paired) .method p{line-height:1.4}
 .sheet:has(.deviation) :is(td,th){padding-block:2px}
 .sheet:has(.deviation) .method p{line-height:1.34}
 .sheet:has(.deviation) h2{margin-top:8px;margin-bottom:4px}
 .sheet:has(.trace) h2{margin-top:8px;margin-bottom:4px}
 .sheet:has(.trace) :is(th,td){font-size:8.5pt;padding-block:2px}
 .sheet:has(.trace) .notes{margin-top:5px}
 .sheet:has(.trace) .zt{margin-top:7px;padding-block:5px}
 .sheet:has(.trace) .zt-plot{height:96px;margin-top:10px;margin-bottom:35px}
 .sheet:has(.trace) .zt-legend{margin-top:2px}
 .sheet:has(.trace) .zt-detail{padding-top:3px}
 .trace details{display:none}
 :lang(en) .zt-plot{height:115px}
}
${plotStyles}
`;
