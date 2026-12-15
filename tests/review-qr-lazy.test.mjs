import test from "node:test";
import assert from "node:assert/strict";
import * as modules from "node:module";
import { setLang } from "../web/src/twin/i18n.js";

class Element {
  children=new Map();
  attributes={};
  listeners={};
  set innerHTML(value) { this.html=value; this.children.clear(); }
  get innerHTML() { return this.html || ""; }
  setAttribute(key,value) { this.attributes[key]=value; }
  removeAttribute(key) { delete this.attributes[key]; }
  addEventListener(name,fn) { this.listeners[name]=fn; }
  querySelector(selector) {
    const print=selector==='[data-action="print"]';
    if (print && !this.html.includes('data-action="print"')) return null;
    if (!this.children.has(selector)) {
      const item=new Element();
      item.disabled=print && this.html.includes('data-action="print" disabled');
      this.children.set(selector,item);
    }
    return this.children.get(selector);
  }
}

const options={skip:typeof modules.registerHooks!=="function" && "Requires synchronous Node module hooks"};
async function setup(t,blocked=false) {
  const popover=new Element(), host=new Element();
  let loads=0, prints=0, selected;
  globalThis.window={location:new URL("https://example.test/twin?mode=internal&bridge=local&bridgePort=123&lang=zh"),
    matchMedia:()=>({matches:false,addEventListener(){}}),addEventListener(){},print(){ prints++; },
    getSelection:()=>({selectAllChildren:node=>{selected=node;}})};
  globalThis.document={getElementById:id=>id==="qr-popover" ? popover : host,body:{classList:{add(){}}}};
  const hooks=modules.registerHooks({resolve(key,ctx,next){
    const js=code=>({shortCircuit:true,url:"data:text/javascript,"+encodeURIComponent(code)});
    if (key==="qrcode-generator") {
      loads++;
      if (blocked) return js('throw Error("offline")');
    }
    if(key==="./dom.js" && ctx.parentURL.includes("/ui/export.js")) return js(`
      let active;
      export function closePopover() { active?.(); active=null; }
      export function openAsPopover(node,trigger,options) { closePopover(); active=options.onClose; }
      export const icon=()=>"", escapeHtml=s=>String(s).replaceAll("<","&lt;").replaceAll(">","&gt;");
    `);
    return next(key,ctx);
  }});
  t.after(()=>{hooks.deregister();delete globalThis.window;delete globalThis.document;setLang("zh");});
  const api=await import("../web/src/twin/ui/export.js?blocked="+blocked);
  return {api,popover,host,loads:()=>loads,prints:()=>prints,selected:()=>selected};
}

test("QR code loads only on request and a late result cannot replace another sensor's label",options,async t=>{
  const {api,popover,host,loads,prints}=await setup(t);
  assert.equal(loads(),0);
  assert.equal(api.downloadCsv.length,3);
  const url=api.shareUrl("#sensor=AM308-01");
  assert.equal(url,"https://example.test/twin?lang=zh#sensor=AM308-01");
  const earlier=api.showQr(null,{title:"First",url:"https://example.test/twin"});
  const first=popover.querySelector(".tw-qr");
  const active=api.showQr(null,{title:"<sensor>",url,printable:true});
  const slot=popover.querySelector(".tw-qr"), print=popover.querySelector('[data-action="print"]');
  assert.ok(print.disabled);
  assert.ok(popover.innerHTML.includes(url));
  await Promise.all([earlier,active]);
  assert.ok(loads()>=1);
  assert.doesNotMatch(first.innerHTML,/<svg/);
  assert.match(slot.innerHTML,/<svg/);
  assert.equal(slot.attributes.role,"img");
  assert.equal(print.disabled,false);
  print.listeners.click();
  assert.equal(prints(),1);
  assert.match(host.innerHTML,/&lt;sensor&gt;/);
  assert.doesNotMatch(host.innerHTML,/<sensor>/);
  assert.match(host.innerHTML,/<svg/);
  assert.ok(host.innerHTML.includes(url));
});

test("the share link works while loading or after a blocked chunk, with localized fallback and no blank print",options,async t=>{
  const {api,popover,prints,selected}=await setup(t,true);
  for(const [lang,hint] of [["zh","请复制链接"],["zh-Hant","請複製連結"],["en","Copy the link"]]) {
    setLang(lang);
    const opening=api.showQr(null,{title:"ZB202",url:api.shareUrl(),printable:true});
    await popover.querySelector('[data-action="copy"]').listeners.click();
    assert.equal(selected(),popover.querySelector(".tw-qr-url"));
    await opening;
    const slot=popover.querySelector(".tw-qr");
    assert.ok(slot.textContent.includes(hint));
    assert.equal(slot.attributes["aria-busy"],undefined);
    assert.ok(popover.querySelector('[data-action="print"]').disabled);
    assert.equal(prints(),0);
  }
});
