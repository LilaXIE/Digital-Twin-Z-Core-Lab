// A virtual canvas on the real front of the modelled display. The physical
// display and its power state are never queried, inferred or changed.
import * as THREE from "three";
import { seatPositions, makeSeating } from "./seating.js";
import { scene, requestRender, getRenderer } from "./viewer.js";
import { activeHomeView } from "./camera-presets.js";
import { settings, ui, on } from "../state.js";
import { t, pick, formatNumber } from "../i18n.js";
import { data } from "../data/store.js";
import { deviceById } from "../data/devices.js";
import { occupancyInfo, lastReadingAt, healthSummary, roomMetric, socketInfo, silenceLimitMs } from "../data/derived.js";
import { latestPlugDemand, PLUG_IDS } from "../data/plug-energy.js";
import { SITE } from "../config/site.js";
import { diagnosticScreen } from "../ui/panel.js";
import { mark } from "../perf.js";

const L = (zh,tc,en)=>pick({zh,"zh-Hant":tc,en});
const clock = new Intl.DateTimeFormat("en-GB",{timeZone:SITE.timeZone,hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
const pad = n=>String(n).padStart(2,"0");

// Derive a rectangular 16:9 glass face from the original world-space mesh,
// excluding the broad backing and the much narrower raised bezel. Fail closed
// after a BIM replacement rather than leaving a free-floating panel behind.
export function displayFace(geometry) {
  if (!geometry?.attributes.normal || !geometry.index) return;
  const { position:p, normal:n }=geometry.attributes;
  const groups=new Map();
  for (let j=0;j<geometry.index.count;j+=3) {
    const ids=[0,1,2].map(k=>geometry.index.getX(j+k));
    if (!ids.every(i=>n.getZ(i)>.999)) continue;
    const [a,b,c]=ids.map(i=>new THREE.Vector3().fromBufferAttribute(p,i));
    const key=Math.round(a.z*10000);
    if (!groups.has(key)) groups.set(key,{ area:0, box:new THREE.Box3() });
    const face=groups.get(key);
    for (const v of [a,b,c]) face.box.expandByPoint(v);
    face.area+=new THREE.Triangle(a,b,c).getArea();
  }
  for (const {box,area} of groups.values()) {
    const size=box.getSize(new THREE.Vector3());
    if (area>1 && Math.abs(size.x/size.y-16/9)<.005 && Math.abs(area-size.x*size.y)<.01) {
      return { width:size.x, height:size.y, center:box.getCenter(new THREE.Vector3()) };
    }
  }
}

function displayValue(now, current) {
  const live = current && !ui.replay;
  const empty = "—";
  if (settings.role==="energy") {
    const meters=PLUG_IDS.map(id=>({...socketInfo(id), maxAgeMs:silenceLimitMs(deviceById(id))}));
    const load=latestPlugDemand(meters,now).value;
    return [L("插座功率","插座功率","Plug load"),live && load!=null?formatNumber(load*1000,0)+" W":empty];
  }
  if (settings.role==="operator") {
    const h=healthSummary();
    return [t("devicesOnline"), live ? h.online+" / "+(h.online+h.offline+h.fault):empty];
  }
  if (settings.role==="occupant") {
    const temp=roomMetric("temperature");
    return [t("temperature"),live && !temp.stale && temp.value!=null?formatNumber(temp.value,1)+" °C":empty];
  }
  const occ=occupancyInfo();
  if (!live || !occ) return [L("座位占用","座位佔用","Occupied"),empty];
  if (occ.measured && occ.totalSeats && occ.seats < occ.totalSeats) return [L("座位信号","座位訊號","Coverage"),occ.seats+" / "+occ.totalSeats];
  return [occ.measured?L("座位占用","座位佔用","Occupied"):t("occupancyEstimated"),
    String(occ.count)+(occ.measured && occ.seats ? " / "+occ.seats : "")];
}

function paint(ctx, [time, date, label, value, status, current]) {
  const {width:W,height:H}=ctx.canvas;
  const left=80, right=W-left;
  const font=getComputedStyle(document.documentElement).getPropertyValue("--font-ui").trim() || "system-ui, sans-serif";
  const white="#fafafa", secondary="#c7c7c9";
  const bg=ctx.createLinearGradient(0,0,W*.74,H);
  bg.addColorStop(0,"#29292b");
  bg.addColorStop(.58,"#19191b");
  bg.addColorStop(1,"#141416");
  ctx.fillStyle=bg;
  ctx.fillRect(0,0,W,H);
  // Fit the type itself instead of horizontally squeezing longer labels.
  function text(str,x,y,size,weight,color,width,align="left") {
    ctx.font=weight+" "+size+"px "+font;
    const measured=ctx.measureText(str).width;
    if (measured>width) ctx.font=weight+" "+Math.floor(size*width/measured)+"px "+font;
    ctx.fillStyle=color;
    ctx.textAlign=align;
    ctx.fillText(str,x,y,width);
    return Math.min(width,ctx.measureText(str).width);
  }
  text("ZB202",left,122,64,540,white,340);
  const statusWidth=text(status,right,119,49,410,current?white:secondary,680,"right");
  ctx.fillStyle=current?white:"#a6a6aa";
  ctx.beginPath();
  ctx.arc(right-statusWidth-30,101,10,0,2*Math.PI);
  ctx.fill();
  text(time,left-12,443,282,340,white,885);
  text("HKT",right,443,56,400,secondary,175,"right");
  const dateWidth=text(date,left,621,50,400,secondary,405);
  const valueWidth=text(value,right,621,62,460,white,345,"right");
  const labelRight=right-valueWidth-32;
  text(label,labelRight,621,48,400,secondary,labelRight-left-dateWidth-56,"right");
}

function initSeats({result, floorY, anchors}) {
  const table = result.byCategory.get("IFCFURNISHINGELEMENT")?.find(item=>/table/i.test(item.name));
  const seats = [...anchors].filter(([id])=>deviceById(id)?.model==="VS341").map(([id,anchor])=>({id,anchor}));
  const points = seatPositions(table?.box, floorY, seats);
  if (!seats.length || seats.length!==points.length) return;
  let group;
  const update=()=>{
    const show=settings.showSeats && !ui.replay && !ui.selection && (ui.view==="ai" || (ui.view==="diagnostics" && !diagnosticScreen()?.plugs) || (ui.view==="home" && activeHomeView()==="interior")) && result.groups.archi.visible;
    document.body.toggleAttribute("data-seating", show);
    if (!group && show) {
      group=makeSeating(points);
      group.visible=false;
      scene.add(group);
    }
    if (!group || group.visible===show) return;
    group.visible=show;
    getRenderer().shadowMap.needsUpdate=true;
    requestRender();
  };
  for (const event of ["settings","view","select","mep","replay","diagnosis","archi-layer"]) on(event,update);
  update();
}

export function initWallDisplay(state) {
  initSeats(state);
  const {result} = state;
  const tv = result.groups.archi.children.find(m=>m.userData.key==="tvBlack");
  const face=displayFace(tv?.geometry);
  if (!face) return;
  const canvas = document.createElement("canvas");
  canvas.width=1280;
  canvas.height=720;
  const ctx=canvas.getContext("2d",{alpha:false});
  if(!ctx) return;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace=THREE.SRGBColorSpace;
  texture.anisotropy=4;
  const display=new THREE.Mesh(new THREE.PlaneGeometry(face.width-.006,face.height-.006),
    new THREE.MeshBasicMaterial({ map:texture,transparent:true,opacity:.88,toneMapped:false,depthWrite:false }));
  display.name="ZB202 virtual display";
  display.position.copy(face.center);
  display.position.z+=.00145;
  display.visible=false;
  display.raycast=()=>{};
  scene.add(display);
  let previous="", pending=0;
  function update() {
    pending=0;
    const history=ui.view==="diagnostics" ? diagnosticScreen()?.reading : null;
    const show = settings.wallDisplay && !ui.replay && !ui.selection && (ui.view==="ai" || !!history || (ui.view==="home" && activeHomeView()==="interior")) && tv.visible && tv.parent.visible;
    if (display.visible!==show) { display.visible=show; requestRender(); }
    if(!show) return;
    const now=history?.t ?? Date.now(), hk=new Date(now+28800000);
    const last=lastReadingAt();
    const current=Boolean(settings.demo || (data().connection.connected && last && last<=now+60000 && now-last<SITE.staleAfterMs));
    const status=settings.demo?t("badgeDemo"):current?t("live"):last?t("stale"):data().connection?.known&&!data().connection.connected?t("disconnected"):t("waitingData");
    const fields=[clock.format(now), hk.getUTCFullYear()+" / "+pad(hk.getUTCMonth()+1)+" / "+pad(hk.getUTCDate()),
      ...(history ? [history.label,history.value,history.status,false] : [...displayValue(now,current),status,current])];
    const key=fields.join("|");
    if(key===previous) return;
    if(!previous) mark("display-ready");
    previous=key;
    paint(ctx,fields);
    texture.needsUpdate=true;
    requestRender();
  }
  const schedule=()=>{ if (!pending) pending=requestAnimationFrame(update); };
  for (const event of ["data","settings","view","mep","replay","select","diagnosis","archi-layer"]) on(event,schedule);
  document.addEventListener("visibilitychange",schedule);
  setInterval(()=>{ if (!document.hidden && display.visible) schedule(); },5000);
  update();
}
