// Shared by the site controller and the in-browser activity comparison.
export const minimumOutdoorAirLps = (people, config) =>
  config.ventilation.perPersonLps * Math.max(0, people) + config.ventilation.perAreaLps * config.room.floorAreaM2;

// Piecewise-linear damper curve and its inverse. The curve must be non-decreasing in airflow.
export function damperToLps(pct, curve) {
  const points = [...curve].sort((a, b) => a[0] - b[0]);
  const x = Math.min(points.at(-1)[0], Math.max(points[0][0], pct));
  for (let i = 1; i < points.length; i += 1) {
    const [x0, y0] = points[i - 1];
    const [x1, y1] = points[i];
    if (x <= x1) return x1 === x0 ? y1 : y0 + (y1 - y0) * (x - x0) / (x1 - x0);
  }
  return points.at(-1)[1];
}

export function lpsToDamper(lps, curve) {
  const points = [...curve].sort((a, b) => a[0] - b[0]);
  if (lps <= points[0][1]) return points[0][0];
  for (let i = 1; i < points.length; i += 1) {
    const [x0, y0] = points[i - 1];
    const [x1, y1] = points[i];
    if (lps <= y1) return y1 === y0 ? x0 : x0 + (x1 - x0) * (lps - y0) / (y1 - y0);
  }
  return points.at(-1)[0];
}
