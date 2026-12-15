// Robust marginal cooling cost for an assumed mixed-air AHU. All
// coefficients are kWh/m³ of outdoor air. For q < q0 the conservative
// increase relative to baseline is (q - q0) * low. For q >= q0 it is
// (q - q0) * high. Without proven economizer operation we give no credit
// for cooling by increasing OA above baseline. Add q0*max(0,low) to EVERY
// policy to keep all stage costs nonnegative for branch-and-bound. The
// shift is constant across feasible solutions and never used for reporting.
export function marginalPenalty(q,q0,rate,minutes=1) {
  const band=rate?.range;
  if(!Number.isFinite(band?.low) || !Number.isFinite(band.high) || band.high < band.low) return 0;
  const shifted=q<=q0?
    (band.low>=0?q*band.low:(q-q0)*band.low):
    q0*Math.max(0,band.low)+(q-q0)*Math.max(0,band.high);
  return minutes*.06*shifted;
}
