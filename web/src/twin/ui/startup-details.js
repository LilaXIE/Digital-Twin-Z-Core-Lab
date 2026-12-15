import { pick } from "../i18n.js";

const L = (zh, traditional, en) => pick({ zh, "zh-Hant": traditional, en });
const steps = [
  ["tw:shell-interactive", "界面可操作", "介面可操作", "Interface ready"],
  ["tw:room-drawn", "三维模型首帧", "三維模型首幀", "First 3D frame"],
  ["tw:first-live-co2", "首个实测 CO₂ 读数", "首個實測 CO₂ 讀數", "First live CO₂ reading"],
];

export function startupDetails(open = false) {
  return `<details class="tw-startup"${open ? " open" : ""}>
    <summary><i class="ph ph-gauge" aria-hidden="true"></i>${L("本次加载耗时", "本次載入耗時", "Page load times")}<i class="ph ph-caret-down" aria-hidden="true"></i></summary>
    <dl aria-live="polite">${steps.map(([name, ...label]) =>
      `<div><dt>${L(...label)}</dt><dd data-mark="${name}">—</dd></div>`).join("")}</dl>
    <p>${L("各项均从打开页面起计，仅在本页显示。演示数据不计入。", "各項均從開啟頁面起計，僅在本頁顯示。示範數據不計入。", "Each time starts at navigation. Shown only on this page. Demo readings are excluded.")}
      <span>${L("手机横屏后加载三维模型。", "手機橫向後載入三維模型。", "Rotate to landscape to load the 3D model.")}</span></p>
  </details>`;
}

// Read only the first mark for each milestone. startTime already uses the
// navigation time origin. Other measures and the current clock are irrelevant.
function readTimes(env) {
  try {
    return steps.map(([name]) => env.performance.getEntriesByName(name, "mark")
      .find(e => e.entryType === "mark" && e.name === name && Number.isFinite(e.startTime) && e.startTime >= 0)?.startTime);
  } catch { return null; }
}

function elapsed(ms) {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`;
}

// Nothing runs while folded. New marks update only the values, never the menu.
export function bindStartupDetails(details, env = globalThis) {
  let observer, disposed = false;
  function stop() {
    observer?.disconnect();
    observer = null;
  }
  function paint() {
    if (disposed || !details.open) return stop();
    const times = readTimes(env);
    const missing = times ? L("等待中", "等待中", "Waiting") : L("不可用", "無法取得", "Unavailable");
    steps.forEach(([name], i) => {
      const field = details.querySelector(`[data-mark="${name}"]`);
      const ms = times?.[i];
      const text = ms === undefined ? missing : elapsed(ms);
      if (field.textContent !== text) {
        field.textContent = text;
        field.toggleAttribute("data-ready", ms !== undefined);
      }
    });
    if (!times?.includes(undefined)) return stop();
    if (!observer && env.PerformanceObserver) {
      try {
        observer = new env.PerformanceObserver(paint);
        observer.observe({ entryTypes: ["mark"] });
      } catch { stop(); } // Reading the snapshot on each open still works.
    }
  }
  details.addEventListener("toggle", paint);
  if (details.open) paint();
  return () => {
    disposed = true;
    details.removeEventListener("toggle", paint);
    stop();
  };
}
