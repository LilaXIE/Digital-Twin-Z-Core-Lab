export const roomStep = 20;

// sensor-history.mjs returns the last reading in each ceil(hours * 6) second
// window. Ask for a slightly longer range so the source windows divide the
// room grid exactly (e.g. 25 h -> 150 s). Clip to the requested room range.
export function particleHours(hours) {
  for (let h = hours; h <= 50; h++) {
    if ((roomStep * 60) % (6 * h) === 0) return h;
  }
  return 50;
}

// Older public bridges omit PM2.5 from room history. Keep the distinction
// between native means and means of observed AM308 last-of-window samples.
export function withParticles(history, samples, completedThrough = history.stop) {
  const sensor=history.sensors?.["AM308-01"];
  if (sensor?.pm25?.length || !Array.isArray(samples) || history.error) return history;
  const step=history.stepMinutes*60000;
  if (!Number.isSafeInteger(step) || step<=0 || !Number.isSafeInteger(history.start) || !Number.isSafeInteger(history.stop)) return history;
  const points=new Map();
  for(const point of samples){
    if(!point) continue;
    const {time,value}=point;
    if(!Number.isSafeInteger(time)||!Number.isFinite(value)||value<0||value>Number.MAX_SAFE_INTEGER||time<=history.start||time>history.stop) continue;
    points.set(time,points.has(time)&&points.get(time)!==value ? null : value);
  }
  const bins=new Map();
  for(const [time,value] of points){
    if(value===null) continue;
    const t=Math.ceil(time/step)*step;
    if(t-step<history.start || t>history.stop || t>completedThrough) continue;
    const b=bins.get(t)??{sum:0,n:0};
    b.sum+=value;b.n++;bins.set(t,b);
  }
  if(!bins.size)return history;
  const pm25=Array.from(bins,([t,b])=>[t,+(b.sum/b.n).toFixed(2)]).sort((a,b)=>a[0]-b[0]);
  history.sensors={...history.sensors,"AM308-01":{...sensor,pm25}};
  history.particleSource="AM308-window-samples";
  return history;
}
