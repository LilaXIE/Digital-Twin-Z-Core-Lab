// Only known local fields can become markup. A remote result has no route
// into this renderer (including data attributes, links and note downloads).
import { pick } from "../i18n.js";

export function renderInvestigation(sections,esc){
  const method=pick({zh:"测点与判断依据","zh-Hant":"測點及判讀依據",en:"Sources and screening rules"});
  const paragraphs=lines=>lines.map(v=>`<p>${esc(v)}</p>`).join("");
  const table=({rows,columns})=>`<table>
    <thead><tr><th scope="col">HKT</th>${columns.map(([label,stamp])=>{
      const [date,time]=stamp.split(" ");
      return `<th scope="col">${esc(label)}<small>${esc(date)}<wbr> ${esc(time)}</small></th>`;
    }).join("")}</tr></thead>
    <tbody>${rows.map(([label,unit,...values])=>`<tr><th scope="row">${esc(label)}<small>${esc(unit)}</small></th>${values.map(v=>`<td>${esc(v)}</td>`).join("")}</tr>`).join("")}</tbody>
    </table>`;
  return `<div class="tw-case">${sections.map((s,i)=>`<section>
      <h4><span>0${i+1}</span>${esc(s.title)}</h4>
      ${paragraphs(s.lines.slice(0,2))}
      ${s.table?table(s.table):""}
      ${paragraphs(s.lines.slice(2))}
      ${s.explanations?.length?`<details><summary>${esc(method)}</summary>${paragraphs(s.explanations)}</details>`:""}
      ${s.foot?`<footer>${esc(s.foot)}</footer>`:""}
    </section>`).join("")}</div>`;
}
