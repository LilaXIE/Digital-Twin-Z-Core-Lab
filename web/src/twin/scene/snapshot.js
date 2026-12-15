// Snapshot export (section 13.10): the current view at 2× resolution plus a clean information
// strip drawn with Canvas 2D (html2canvas cannot reproduce backdrop-filter, so it is not used).
import { getRenderer, getCanvas, renderNow, resize } from "./viewer.js";

function hongKongStamp(timeMs) {
  const local = new Date(timeMs + 8 * 3600000);
  const pad = (n) => String(n).padStart(2, "0");
  return {
    file: `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())}_${pad(local.getUTCHours())}${pad(local.getUTCMinutes())}`,
    label: `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())} ${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())} HKT`,
  };
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// All measurements are in CSS pixels. Reserve separate bands for attribution,
// readings and capture details, keeping a clear centre for the model.
function paintOverlay(ctx, width, height, info, stamp) {
  const compact = width < 840 || height < 520;
  const pad = compact ? 12 : 24, gap = compact ? 7 : 10;
  const inset = compact ? 14 : 22, small = compact ? 11 : 12;
  const titleHeight = (compact ? 78 : 98) + (info.illustration ? 19 : 0);
  const chipHeight = compact ? 57 : 66, badgeHeight = compact ? 28 : 36;
  const text = info.dark ? "#eef1f5" : "#12161d";
  const muted = info.dark ? "rgba(238,241,245,0.76)" : "rgba(18,22,29,0.68)";
  const panel = info.dark ? "rgba(22,24,28,0.89)" : "rgba(250,251,253,0.93)";
  const font = (weight, size) => { ctx.font = `${weight} ${size}px ${info.font}`; };
  const measure = value => ctx.measureText(value).width;
  const plate = (x, y, w, h, r, fill = panel) => {
    ctx.fillStyle = fill;
    roundRect(ctx, x, y, w, h, r);
    ctx.fill();
  };
  const line = (value, x, y, maxWidth, color = muted) => {
    ctx.fillStyle = color;
    ctx.fillText(value, x, y, maxWidth);
  };
  const meta = `${stamp.label} · ${info.theme}`;
  const labels = info.values.map(item => item.status ? `${item.label} · ${item.status}` : item.label);
  const badges = [
    [info.demo, "rgba(193,91,5,0.96)"], [info.replayLabel, "rgba(79,70,229,0.96)"],
  ].filter(([label]) => label);
  font(600, compact ? 12 : 15);
  const badgeWidths = badges.map(([label]) => Math.ceil(measure(label)) + (compact ? 20 : 36));
  const badgeWidth = badgeWidths.reduce((a,b) => a + b, 0) + (badges.length > 1 ? gap : 0);

  function layout(w) {
    const available = w - 2 * pad;
    const titleWidth = Math.min(available, compact ? 296 : 420);
    const stacked = badges.length > 0 && titleWidth + gap + badgeWidth > available;
    const top = pad + titleHeight + (stacked ? gap + badgeHeight : 0);
    const capacity = Math.max(1, Math.floor((available + gap) / ((compact ? 132 : 164) + gap)));
    const rows = Math.ceil(labels.length / capacity);
    const columns = rows ? Math.ceil(labels.length / rows) : 1;
    const chipWidth = Math.min(compact ? 180 : 208, (available + gap) / columns - gap);
    const bottom = pad + 24 + rows * (chipHeight + gap);
    return { available, titleWidth, stacked, top, columns, chipWidth, bottom };
  }

  // Short landscape viewports and unusually long lists can exhaust the centre.
  // Shrinking the overlay also increases the room for columns, never the row count.
  let scale = Math.min(1, width / 320);
  const first = layout(width / scale);
  scale = Math.min(scale, height / (first.top + first.bottom + 92));
  const w = width / scale, h = height / scale;
  const { available, titleWidth, stacked, columns, chipWidth, bottom } = layout(w);
  ctx.save();
  ctx.scale(2 * scale, 2 * scale);
  ctx.textBaseline = "middle";

  if (info.demo) {
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.rotate(-Math.PI / 9);
    font(700, Math.min(120, h * 0.14, w * 0.12));
    ctx.textAlign = "center";
    line(info.demo, 0, 0, Math.min(w * 0.76, h * 1.45), "rgba(217,115,13,0.12)");
    ctx.restore();
  }

  plate(pad, pad, titleWidth, titleHeight, compact ? 16 : 22);
  const titleX = pad + inset, titleSpace = titleWidth - 2 * inset;
  font(600, compact ? 21 : 26);
  line(info.room, titleX, pad + (compact ? 21 : 31), titleSpace, text);
  font(500, compact ? 11 : 13);
  line(meta, titleX, pad + (compact ? 44 : 59), titleSpace);
  line(info.subtitle, titleX, pad + (compact ? 61 : 79), titleSpace);
  if (info.illustration) {
    font(600, small);
    line(info.illustration, titleX, pad + (compact ? 80 : 98), titleSpace, text);
  }

  // Simulation and historical replay can both be active.
  const badgeY = stacked ? pad + titleHeight + gap : pad;
  const badgeGap = badges.length > 1 ? gap : 0;
  const badgeScale = Math.min(1, (available - badgeGap) / Math.max(1, badgeWidth - badgeGap));
  let badgeX = stacked ? pad : w - pad - badgeWidth;
  font(600, compact ? 12 : 15);
  ctx.textAlign = "center";
  badges.forEach(([label, fill], i) => {
    const bw = badgeWidths[i] * badgeScale;
    plate(badgeX, badgeY, bw, badgeHeight, Math.min(bw, badgeHeight) / 2, fill);
    line(label, badgeX + bw / 2, badgeY + badgeHeight / 2, Math.max(1, bw - 14), "#fff");
    badgeX += bw + gap;
  });
  ctx.textAlign = "left";

  info.values.forEach((item, i) => {
    const x = pad + (i % columns) * (chipWidth + gap);
    const y = h - bottom + Math.floor(i / columns) * (chipHeight + gap);
    const inner = compact ? 10 : 14;
    plate(x, y, chipWidth, chipHeight, compact ? 14 : 18);
    const labelY = y + (compact ? 16 : 19);
    ctx.fillStyle = item.color;
    ctx.beginPath();
    ctx.arc(x + inner + 4, labelY, 4, 0, Math.PI * 2);
    ctx.fill();
    font(500, small);
    line(labels[i], x + inner + 14, labelY, chipWidth - 2 * inner - 14);
    const valueY = y + (compact ? 39 : 45);
    const unitWidth = Math.min(measure(item.unit), chipWidth / 3);
    const valueSpace = chipWidth - 2 * inner - (item.unit ? unitWidth + 5 : 0);
    font(300, compact ? 23 : 28);
    line(item.value, x + inner, valueY, valueSpace, text);
    if (item.unit) {
      const unitX = x + inner + Math.min(valueSpace, measure(item.value)) + 5;
      font(500, small);
      line(item.unit, unitX, valueY + 3, unitWidth);
    }
  });

  font(500, small);
  const creditWidth = Math.min(available, measure(info.footer) + 22);
  plate(w - pad - creditWidth, h - pad - 24, creditWidth, 24, 12);
  line(info.footer, w - pad - creditWidth + 11, h - pad - 12, creditWidth - 22);
  ctx.restore();
}

export async function captureSnapshot(info) {
  const renderer = getRenderer();
  const canvas = getCanvas();
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (!width || !height) throw new Error("The scene has no visible capture area");
  const out = document.createElement("canvas");
  out.width = width * 2;
  out.height = height * 2;
  const ctx = out.getContext("2d");
  if (!ctx) throw new Error("Snapshot canvas unavailable");
  const sky = ctx.createLinearGradient(0, 0, 0, out.height);
  sky.addColorStop(0, info.skyTop);
  sky.addColorStop(1, info.skyBottom);
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, out.width, out.height);

  const previousRatio = renderer.getPixelRatio();
  const previousTarget = renderer.getRenderTarget();
  try {
    renderer.setPixelRatio(2);
    renderer.setSize(width, height, false);
    renderNow();
    ctx.drawImage(canvas, 0, 0, out.width, out.height);
  } finally {
    // A failed post-processing pass may leave its offscreen target bound.
    if (renderer.getRenderTarget() !== previousTarget) renderer.setRenderTarget(previousTarget);
    renderer.setPixelRatio(previousRatio);
    resize();
  }

  const stamp = hongKongStamp(info.timeMs);
  paintOverlay(ctx, width, height, info, stamp);
  const blob = await new Promise(resolve => out.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("Snapshot PNG encoding failed");
  // Only the download needs all pixels. The flying preview is at most 320 CSS px.
  const preview = document.createElement("canvas");
  const previewScale = Math.min(1, 640 / out.width, 1280 / out.height);
  preview.width = Math.max(1, Math.round(out.width * previewScale));
  preview.height = Math.max(1, Math.round(out.height * previewScale));
  const previewContext = preview.getContext("2d");
  previewContext?.drawImage(out, 0, 0, preview.width, preview.height);
  const thumbnail = (previewContext ? preview : out).toDataURL("image/jpeg", 0.75);
  const link = document.createElement("a");
  const url = URL.createObjectURL(blob);
  try {
    link.href = url;
    link.download = `ZB202_${stamp.file}.png`;
    document.body.appendChild(link);
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  return { thumbnail, filename: link.download };
}
