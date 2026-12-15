// Compatibility for an installed read-only bridge without bulk history.
// Reuse the same closed-window reducer and the visitor's existing request lane.
// Each grid is prepared once per boundary, only while a viewer is connected.
// No extra sockets, files, write commands, personal records or forecast data.
import { gridPacket, historyGrid } from "../web/src/shared/history-grid.js";
import { loadRange } from "../web/src/twin/data/diagnostic-history.js";

export function createPreviewGrid({now=Date.now, delay=6000}={}) {
  const records = new Map(), viewers = new Set(), cooldown = new Map();
  const floorTime = n=>historyGrid(n,now()).stop;
  let timer, running;
  function lookup(days,stop,force=false) {
    const range=historyGrid(days,now());
    if (!range || range.stop!==stop) return null;
    if (force) {
      records.delete(days);
      if (running?.days===days) {
        running.obsolete=true;
        // Stop submitting the remaining speculative reads. The relay still
        // drains any sent query for foreground viewers sharing that request.
        running.controller.abort();
      }
      cooldown.set(days,now()+75000);
      return null;
    }
    const packet=records.get(days);
    if (packet && packet.stop===stop && packet.observedAt<=now()) return {...packet,cached:true};
    return null;
  }
  function schedule(after) {
    clearTimeout(timer);
    if (viewers.size && !running) {
      timer=setTimeout(advance,after);
      timer.unref?.();
    }
  }
  async function advance(){
    if (running || !viewers.size) return;
    const days=[7,30].find(d=>!lookup(d,floorTime(d)) && !(cooldown.get(d)>now()));
    if (!days) {
      const waits = [7,30].map(d=>{
        const range=historyGrid(d,now());
        return lookup(d,range.stop) ? range.stop+range.stepMinutes*60000-now()+3000 : cooldown.get(d)-now();
      });
      schedule(Math.max(1000,Math.min(...waits)));
      return;
    }
    const viewer=viewers.values().next().value;
    const controller=new AbortController();
    const task=running={days,viewer,controller};
    const stop=floorTime(days);
    try {
      const result=await loadRange({kind:"live", requestDiagnosticSensor:viewer},days,
        {priority:"pm25", signal:controller.signal});
      if (task.obsolete || result.failed.length || controller.signal.aborted || stop!==floorTime(days)) return;
      const packet=gridPacket(result,(id,key)=>key==="activePower"?result.sockets[id]:result.sensors[id]?.[key],Date.parse(result.capturedAt));
      if (packet) records.set(days,packet);
    } catch { /* interactive requests still go through the ordinary visitor relay */ }
    finally {
      if (!controller.signal.aborted && !task.obsolete && !lookup(days,stop)) cooldown.set(days,now()+120000);
      running=null;
      schedule(1000);
    }
  }
  function watch(viewer) {
    viewers.add(viewer);
    if (viewers.size===1) schedule(delay);
    return ()=>{
      viewers.delete(viewer);
      if (running?.viewer===viewer) running.controller.abort();
      if (!viewers.size) clearTimeout(timer);
    };
  }
  return {lookup,watch};
}
