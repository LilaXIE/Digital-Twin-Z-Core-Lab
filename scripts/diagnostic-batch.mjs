// ZB202 visitor diagnostics. No user-supplied fields, IDs, dates or filters
// enter Flux. One query reads the grid, the room reducer still runs client-side.
import { AIR, PLUGS, CHANNELS, gridPacket, historyGrid } from "../web/src/shared/history-grid.js";
import { calibratedHistory, fieldPrefix, historyValue, normalizeField as fieldOf } from "./sensor-fields.mjs";

const slots = new Set(CHANNELS.map(([id,key]) => id+"/"+key));
const measurements = [...AIR,...PLUGS].flatMap(id=>[id.replaceAll("-","_"),id]);
const condition = measurements.map(n=>"r._measurement == "+JSON.stringify(n)).join(" or ");
const stamp = n => 'time(v: "' + new Date(n).toISOString() + '")';

export function historyFlux(bucket, range, start = range.start) {
  return `from(bucket: ${JSON.stringify(bucket)})
  |> range(start: ${stamp(start)}, stop: ${stamp(range.stop)})
  |> filter(fn: (r) => ${condition})
  |> filter(fn: (r) => r._field =~ /(?i)${fieldPrefix}/)
  |> aggregateWindow(every: ${range.stepMinutes}m, fn: last, createEmpty: false)
  |> keep(columns: ["_time", "_value", "_measurement", "_field"])`;
}

// Tail updates replace, never patch over, the entire overlap. A late or
// withdrawn reading is reflected on the next refresh. A failure is not
// published as a new observation and never poisons subsequent requests.
export function packetFromRows({range, start=range.start, previous, rows, normalizeField=fieldOf, config, now}) {
  const series = new Map();
  if (previous) {
    for (const [id,key,array] of previous.matrix) {
      array.forEach((v,i)=>{
        const t=previous.start+(i+1)*previous.stepMinutes*60000;
        if (v!==null && t>range.start && t<=start) append(id+"/"+key,t,v);
      });
    }
  }
  function append(code,time,v) {
    if (!series.has(code)) series.set(code,[]);
    series.get(code).push([time,v]);
  }
  const current = new Map();
  for (const row of rows) {
    const time = Date.parse(row._time);
    if (!(time>start && time<=range.stop)) continue;
    const id = String(row._measurement).replaceAll("_","-");
    const field = normalizeField(row._field)?.key;
    const code = id+"/"+field;
    if (!slots.has(code)) continue;
    const value = historyValue(field,row._value);
    if (!current.has(code)) current.set(code,[]);
    current.get(code).push([time,value]);
  }
  for (const [code,points] of current) {
    const [id,field] = code.split("/");
    const values = field==="co2" ? calibratedHistory(id,points,config) : points;
    for (const [time,v] of values) append(code,time,v);
  }
  return gridPacket(range,(id,key)=>series.get(id+"/"+key),now);
}

// A process has at most two saved grids and one in-flight task per duration.
// Launch on first interest. While viewers remain, precompute each newly
// closed grid. No background queries without viewers. Refresh the whole
// range periodically to catch older backfills/corrections.
export function createBatchHistory({query, bucket, normalizeField, config, now=Date.now, hasViewers=()=>false}) {
  const saved = new Map(), jobs = new Map(), timers = new Map(), cooldown = new Map();
  const error = code=>({type:"diagnostic-history",error:code});
  function schedule(range) {
    const {days,stop,stepMinutes} = range;
    clearTimeout(timers.get(days));
    const timer = setTimeout(()=>{
      timers.delete(days);
      if (hasViewers()) void read({days});
    },Math.max(1000,stop+stepMinutes*60000+2500-now()));
    timer.unref?.();
    timers.set(days,timer);
  }
  async function read({days,stop,force=false}) {
    const at = now(), range = historyGrid(days,at);
    if (!range || (stop!=null && stop!==range.stop)) return error("mismatch");
    const prior = saved.get(days), active = jobs.get(days);
    if (force) {
      // A rate-limited refresh falls back to per-device reads. Do not let
      // that fresher result later regress to a pre-refresh shared packet.
      saved.delete(days);
      if (active && !active.force) active.obsolete=true;
    }
    if (active) {
      if (active.stop!==range.stop || active.obsolete) return error("busy");
      return active.promise;
    }
    if (!force && prior?.packet.stop===range.stop && at>=prior.packet.observedAt) {
      schedule(range);
      return {...prior.packet,cached:true};
    }
    // Bound uncached refresh work across clients. A manual refresh cannot
    // silently claim success with the previous packet.
    const last = cooldown.get(days);
    if (last?.stop===range.stop && at-last.at<10000) return error("busy");
    cooldown.set(days,{stop:range.stop,at});
    const previous = !force && prior && at>=prior.packet.observedAt &&
        at-prior.fullAt<6*3600000 && prior.packet.stop<range.stop ? prior.packet : null;
    // Re-read at least four hours, extending across clock boundaries.
    const step = range.stepMinutes * 60000;
    const start = previous ? Math.max(range.start,previous.stop-Math.ceil(14400000/step)*step) : range.start;
    const job = {stop:range.stop,force,obsolete:false};
    job.promise = Promise.resolve().then(async()=>{
      const rows = await query(historyFlux(bucket,range,start));
      const packet = packetFromRows({range,start,previous,rows,normalizeField,config,now:at});
      if (!packet) return error("empty");
      if (!job.obsolete && now()<range.stop+step) {
        saved.set(days,{packet,fullAt:previous ? prior.fullAt : at});
        schedule(range);
      }
      return packet;
    }).catch(()=>error("unavailable")).finally(()=>jobs.delete(days));
    jobs.set(days,job);
    return job.promise;
  }
  let warming;
  function prepare() {
    if (warming) return;
    warming=setTimeout(async()=>{
      try {
        if (hasViewers()) await read({days:7});
        if (hasViewers()) await read({days:30});
      } finally { warming=null; }
    },8000);
    warming.unref?.();
  }
  return {read,prepare,close(){ clearTimeout(warming); for (const timer of timers.values()) clearTimeout(timer); timers.clear(); }};
}
