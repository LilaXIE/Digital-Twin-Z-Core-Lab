// Wire contract for CLOSED, last-sample windows. A time is the end of a
// window, never an instrument timestamp. Null means unobserved, including
// conflicting duplicates. The array position is authoritative, not a count.
export const AIR = ["AM103-05","AM103-06","AM103-07","AM103-08","AM308-01"];
export const PLUGS = ["WS523-01","WS523-02","WS523-03","WS523-04"];
export const CHANNELS = [
  ...AIR.flatMap(id => ["co2","temperature","humidity"].map(key=>[id,key])),
  ["AM308-01","pm25"],
  ...PLUGS.map(id=>[id,"activePower"])
];

export function historyGrid(days, now = Date.now()) {
  if (![7,30].includes(days) || !Number.isSafeInteger(now) || now < 0) return null;
  const requestHours = days === 7 ? 200 : 720;
  const step = requestHours * 6000; // legacy bridge groups into 600 buckets
  const stop = Math.floor(now / step) * step;
  const hours = days * 24;
  return {days,hours,requestHours,stepMinutes:step/60000,start:stop-hours*3600000,stop,expected:hours*3600000/step};
}

export function validSample(key, value) {
  if (!Number.isFinite(value) || value > Number.MAX_SAFE_INTEGER) return false;
  switch (key) {
    case "co2": return value > 0 && value <= 1e6;
    case "temperature": return value >= -100 && value <= 100;
    case "humidity": return value >= 0 && value <= 100;
    case "pm25": case "activePower": return value >= 0;
    default: return false;
  }
}

export function gridPacket(range, series, observedAt) {
  const {days,start,stop,expected,stepMinutes} = range;
  const matrix = [];
  for (const [id,key] of CHANNELS) {
    const data = Array(expected).fill(null);
    const points = series(id,key);
    if (!Array.isArray(points)) return null;
    const seen = new Set();
    for (const [time,value] of points) {
      const i = (time-start)/(stepMinutes*60000)-1;
      if (!Number.isInteger(i) || i<0 || i>=expected) continue;
      if (!validSample(key,value) || (seen.has(i) && data[i]!==value)) data[i]=null;
      else data[i]=value;
      seen.add(i);
    }
    if (!data.some(n=>n!==null)) return null;
    matrix.push([id,key,data]);
  }
  return {type:"diagnostic-history",version:1,site:"ZB202",days,start,stop,stepMinutes,aggregation:"last",observedAt,matrix};
}

// Reject partial batches if even one required channel is absent. Gaps inside
// a channel, on the other hand, are evidence and must stay visible.
export function unpackGrid(packet, range, now = Date.now()) {
  if (packet?.type!=="diagnostic-history" || packet.error || packet.site!=="ZB202" ||
      packet.version!==1 || packet.aggregation!=="last" || packet.days!==range.days ||
      packet.stop!==range.stop || packet.start!==range.start || packet.stepMinutes!==range.stepMinutes ||
      !Number.isSafeInteger(packet.observedAt) || packet.observedAt<range.stop ||
      packet.observedAt>now+30000 || !Array.isArray(packet.matrix) || packet.matrix.length!==CHANNELS.length) return null;
  const sensors = {}, sockets = {};
  for (const [index,[id,key]] of CHANNELS.entries()) {
    const channel=packet.matrix[index];
    if (!Array.isArray(channel) || channel.length!==3 || channel[0]!==id || channel[1]!==key ||
        !Array.isArray(channel[2]) || channel[2].length!==range.expected) return null;
    const values = [];
    for (const [i,v] of channel[2].entries()) {
      if (v === null) continue;
      if (!validSample(key,v)) return null;
      values.push([range.start+(i+1)*range.stepMinutes*60000,v]);
    }
    if (!values.length) return null;
    if (key==="activePower") sockets[id]=values;
    else (sensors[id] ||= {})[key]=values;
  }
  return {...range, kind:"sampled",aggregation:"last",sensors,sockets,requiredSocketIds:[...PLUGS],
    failed:[],failureReasons:{},socketGroupComplete:true,capturedAt:new Date(packet.observedAt).toISOString(),
    retrieval:packet.cached===true ? "shared" : "batch"};
}
