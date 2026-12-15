// node scripts/check-twin-build.mjs after vite build. Count the document, its
// explicit hints and transitive static imports. Browser timing tests separately
// cover runtime fetches, e.g. telemetry, user-selected panels and late finishes.
import { readdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";
import { gunzipSync, gzipSync } from "node:zlib";
import { parseSync } from "vite";

const dist = new URL("../dist/", import.meta.url);
const page = new URL("twin.html", dist);
const html = readFileSync(page, "utf8");
const problems = new Set();
const check = (condition, message) => { if (!condition) problems.add(message); };
const kib = bytes => (bytes / 1024).toFixed(1);
const packages = new Map();

// Catch common packaging mistakes without printing sensitive file contents.
for (const name of readdirSync(dist, {recursive: true})) {
  check(!/(^|[\\/])(?:\.env(?:\..*)?|scripts[\\/])|\.(?:map|ps1|cmd|rvt|fbx)$/i.test(name),
    `Unexpected private source file or sourcemap in dist: ${name}`);
  if (!/\.(?:html|css|m?js|json|md|bim|zbd)$/i.test(name)) continue;
  const file = new URL(name, dist);
  const source = /\.(?:bim|zbd)$/i.test(name) ? bimHeader(file) : readFileSync(file, "utf8");
  check(!/(?:[a-z]:[\\/]+Users[\\/]|\/(?:Users|home)\/[\w.-]+\/|file:\/\/\/)/i.test(source),
    `Local filesystem path in ${name}`);
  check(!/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|sourceMappingURL=data:/i.test(source),
    `Private key or inline sourcemap in ${name}`);
}

// The gzipped BIM also contains public metadata copied from IFC.
function bimHeader(file) {
  const data = gunzipSync(readFileSync(file));
  const length = data.readUInt32LE(4);
  const header = data.toString("utf8", 8, 8 + length);
  const manifest = JSON.parse(header);
  const start = (length + 11) & ~3;
  check(start + manifest.bytes === data.length, "Invalid BIM package length");
  const overlay = file.pathname.endsWith(".zbd");
  if (overlay) {
    check(data.readUInt32BE() === 0x5a424431 && manifest.version === 1 && manifest.digital?.lines,
      "Invalid digital overlay package");
  } else {
    check(data.readUInt32BE() === 0x5a423230 && manifest.version === 3 && !manifest.digital?.lines &&
      ["archi", "mep", "sensor"].every(id => manifest.models?.[id]?.length), "Invalid or incomplete BIM package");
  }
  packages.set(file.href, { manifest, binary: data.subarray(start) });
  return header;
}

const packageAt = ext => packages.get(new URL("models/fragments/zb202." + ext, dist).href);
const primary = packageAt("bim"), overlay = packageAt("zbd");
check(primary && overlay, "Missing main BIM or deferred digital overlay");
if (primary && overlay) {
  const digest = createHash("sha256")
    .update(JSON.stringify({ sources: primary.manifest.sources, packedDigital: overlay.manifest.digital }))
    .update(overlay.binary).digest("hex");
  check(primary.manifest.digital?.key === digest && overlay.manifest.key === digest,
    "BIM and digital overlay are not from the same build");
  // A paired but stale set would still disagree with the offline fallback.
  for (const [id, name] of [["archi", "Lab-archi.frag"], ["mep", "Lab-mep.frag"], ["sensor", "Sensor.frag"]]) {
    const source = readFileSync(new URL("models/fragments/" + name, dist));
    check(primary.manifest.sources?.[id] === createHash("sha256").update(source).digest("hex"),
      "Stale BIM source " + name + ". Run node scripts/compile-bim.mjs");
  }
}

// Only the trusted HTML bootstrap runs here, without starting the application.
// Exercise the actual media check and the explicit "open 3D" override.
function requests(width, search) {
  const links = [];
  const dataset = {};
  const context = {
    innerWidth: width, location: {search}, URLSearchParams,
    localStorage: {getItem: () => null},
    matchMedia: query => ({matches: query.includes("orientation: portrait") &&
      width <= Number(query.match(/max-width:\s*(\d+)px/)?.[1])}),
    document: {
      documentElement: {dataset, hasAttribute: attr => attr.replace(/^data-/, "") in dataset},
      createElement: () => ({}), head: {append: link => links.push(link)},
    },
  };
  for (const [, script, code, link] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>|<link\b([^>]+)>/gi)) {
    const attrs = Object.fromEntries([...(script ?? link).matchAll(/(\w+)\s*=\s*["']([^"']+)["']/g)].map(m => [m[1], m[2]]));
    if (script !== undefined && !attrs.src) runInNewContext(code, context, {timeout: 500});
    else if (attrs.src) links.push({href: attrs.src});
    else if (["preload", "modulepreload", "stylesheet"].includes(attrs.rel)) links.push(attrs);
  }
  return links;
}

const assets = new Map();
function inspect(url) {
  if (assets.has(url.href)) return assets.get(url.href);
  const data = readFileSync(url);
  const name = url.href.slice(dist.href.length);
  const deps = [];
  if (/\.m?js$/.test(url.pathname)) {
    // Parse ESM rather than matching JS filenames. Vite also writes the names
    // of every lazy dependency into a string array in the main chunk.
    const {module, errors} = parseSync(url.pathname, data.toString());
    if (errors.length) throw Error(`Cannot parse ${name}: ${errors[0].message}`);
    for (const entry of module.staticImports) deps.push(entry.moduleRequest.value);
    for (const group of module.staticExports) {
      for (const entry of group.entries) if (entry.moduleRequest) deps.push(entry.moduleRequest.value);
    }
  } else if (/\.css$/.test(url.pathname)) {
    check(!/@import\b/i.test(data.toString()), `Unexpected CSS import waterfall in ${name}`);
  }
  const bytes = /\.(?:html|css|m?js)$/.test(url.pathname) ? gzipSync(data).length : data.length;
  const result = {name, bytes, deps};
  assets.set(url.href, result);
  return result;
}

function budget(label, width, search, include3D, maxRequests, maxKiB) {
  const graph = new Map();
  function visit(url) {
    if (!url.href.startsWith(dist.href)) throw Error(`${label}: external or out-of-tree entry dependency`);
    if (graph.has(url.href)) return;
    const asset = inspect(url);
    graph.set(url.href, asset);
    for (const specifier of asset.deps) visit(new URL(specifier, url));
  }
  visit(page);
  const links = requests(width, search);
  for (const link of links) visit(new URL(link.href, page));
  const files = [...graph.values()];
  const bytes = files.reduce((sum, file) => sum + file.bytes, 0);
  const hints = links.map(link => link.href);
  const has = pattern => files.some(file => pattern.test(file.name));
  for (const file of files) {
    check(!/(?:^|\/)(?:diagnostic|report|weekly-report|ai-page|cases|findings|dist-|worker-|fragments-)|\.(?:frag|zbl|zbd|wasm|jpg)\b/i.test(file.name),
      `${label}: deferred asset is now critical: ${file.name}`);
  }
  for (const pattern of [/\/twin-app-/, /\/twin-early-/, /\/twin-icons\.woff2$/, /\.css$/]) {
    check(has(pattern), `${label}: missing shell asset ${pattern}`);
  }
  for (const pattern of [/\/renderer-/, /\/three-gl-/, /\/zb202\.bim\b/]) {
    check(has(pattern) === include3D && hints.some(h => pattern.test(h)) === include3D,
      `${label}: expected ${include3D ? "a preload for" : "no initial request for"} ${pattern}`);
  }
  if (include3D) {
    const bim = links.filter(link => /\/zb202\.bim\b/.test(link.href));
    const app = [...graph.keys()].find(url => /\/twin-app-/.test(graph.get(url).name));
    check(bim.length === 1 && bim[0].as === "fetch" && bim[0].crossOrigin === "anonymous" &&
      app && readFileSync(new URL(app), "utf8").includes(bim[0].href),
      `${label}: check BIM hint count, CORS mode and URL against the actual fetch`);
  }
  console.log(`${label}: ${graph.size}/${maxRequests} requests, ${kib(bytes)}/${maxKiB} KiB (gzip text + binary)`);
  if (graph.size > maxRequests || bytes > maxKiB * 1024) {
    problems.add(`${label}: over budget. ${files.map(f => f.name + " " + kib(f.bytes) + " KiB").join(", ")}`);
  }
}

budget("Portrait phone", 390, "", false, 10, 365);
budget("Desktop", 1440, "", true, 13, 900);
budget("Portrait 3D", 390, "?bim=1", true, 13, 900);
if (problems.size) {
  console.error([...problems].join("\n"));
  process.exitCode = 1;
}
