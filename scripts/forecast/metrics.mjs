// Forecast scoring. Point accuracy (MAE, RMSE, bias), skill against a reference forecast,
// and interval quality (coverage, width, pinball loss, interval score).

const finite = Number.isFinite;

export function pointScores(pairs) {
  let n = 0;
  let abs = 0;
  let square = 0;
  let signed = 0;
  for (const { actual, predicted } of pairs) {
    if (!finite(actual) || !finite(predicted)) continue;
    const error = predicted - actual;
    n += 1; abs += Math.abs(error); square += error * error; signed += error;
  }
  return n ? { n, mae: abs / n, rmse: Math.sqrt(square / n), bias: signed / n } : { n: 0, mae: null, rmse: null, bias: null };
}

// 1 − MAE_model / MAE_reference: positive means better than the reference, 0 means no better.
export const skill = (modelMae, referenceMae) => (finite(modelMae) && finite(referenceMae) && referenceMae > 0 ? 1 - modelMae / referenceMae : null);

export function quantile(sorted, p) {
  if (!sorted.length) return null;
  const position = Math.min(sorted.length - 1, Math.max(0, p * (sorted.length - 1)));
  const low = Math.floor(position);
  const high = Math.ceil(position);
  return sorted[low] + (sorted[high] - sorted[low]) * (position - low);
}

export const pinball = (actual, predicted, p) => (actual >= predicted ? p * (actual - predicted) : (1 - p) * (predicted - actual));

// rows: [{ actual, low, high }] for a central interval with nominal coverage `level` (e.g. 0.8).
export function intervalScores(rows, level) {
  const alpha = 1 - level;
  let n = 0;
  let inside = 0;
  let width = 0;
  let score = 0;
  for (const { actual, low, high } of rows) {
    if (![actual, low, high].every(finite)) continue;
    n += 1;
    if (actual >= low && actual <= high) inside += 1;
    width += high - low;
    // Winkler interval score: width plus a penalty for misses, lower is better.
    score += high - low + (actual < low ? 2 / alpha * (low - actual) : 0) + (actual > high ? 2 / alpha * (actual - high) : 0);
  }
  return n ? { n, coverage: inside / n, width: width / n, score: score / n } : { n: 0, coverage: null, width: null, score: null };
}
