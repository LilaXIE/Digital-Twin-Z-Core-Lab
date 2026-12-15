import { defineConfig } from "vite";
import { resolve } from "node:path";

export default defineConfig({
  root: "web",
  base: "./",
  // The outdoor-curve relay (api/open-meteo.js, a Vercel function) served by the dev server too.
  plugins: [{
    // launch.js opens the visitor socket before loading the application. Let
    // the HTML scanner request the shared shell in parallel, skipping all
    // on-demand themes, WebGL code and the PC-only model on portrait phones.
    name: "twin-shell-hints",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(html, { bundle, filename }) {
        if (!filename.endsWith("twin.html") || !bundle) return html;
        const entries = Object.values(bundle).filter(file=>file.type==="chunk");
        const app = entries.find(chunk=>chunk.name==="twin-app");
        if (!app) return html;
        const seen = new Set(entries.filter(e=>e.isEntry || e.name==="twin-early").map(e=>e.fileName));
        const tags = [];
        function visit(name) {
          const asset = bundle[name];
          if (!asset || asset.type!=="chunk" || seen.has(name)) return;
          seen.add(name);
          tags.push({ tag:"link", attrs:{ rel:"modulepreload", href:"./"+name, crossorigin:true }, injectTo:"head" });
          asset.imports.forEach(visit);
        }
        visit(app.fileName);
        const gl = entries.filter(c=>c.name==="three-gl" || c.name==="renderer").map(c=>"./"+c.fileName);
        if (gl.length) tags.push({
          tag:"script", injectTo:"head",
          children:`if (!document.documentElement.hasAttribute("data-phone") || new URLSearchParams(location.search).get("bim")==="1") {
            for(const url of ${JSON.stringify(gl)}) {
              const link=document.createElement("link");
              link.rel="modulepreload"; link.crossOrigin="anonymous"; link.href=url;
              link.fetchPriority="low"; document.head.append(link);
            }
          }`,
        });
        return tags;
      },
    },
  },{
    name: "open-meteo-relay",
    configureServer(server) {
      server.middlewares.use("/api/open-meteo", async (req, res) => {
        const { default: handler } = await import("./api/open-meteo.js");
        const reply = {
          status(code) { res.statusCode = code; return reply; },
          setHeader: (key, value) => res.setHeader(key, value),
          json(value) { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(value)); },
          send(body) { res.end(body); },
        };
        await handler({ url: req.originalUrl }, reply);
      });
    },
  }],
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      // Keep the transport tiny and early, and the WebGL implementation
      // optional on phones. Avoid a waterfall of shared UI micro-chunks.
      output: {
        codeSplitting: {
          groups: [
            {name:"twin-app", test:/\/twin\/app\.js$/},
            {name:"twin-early", test:/\/twin\/launch\.js$|\/shared\/bridge-url\.js$|\/twin\/data\/handshake\.js$/, priority:15},
            {name:"three-core", test:/\/three\.core\.js$/, priority:14},
            {name:"three-gl", test:/\/three\.module\.js$/, priority:13, includeDependenciesRecursively:false},
          ],
        },
      },
      input: {
        index: resolve(process.cwd(), "web/index.html"),
        overview: resolve(process.cwd(), "web/overview.html"),
        device: resolve(process.cwd(), "web/device.html"),
        twin: resolve(process.cwd(), "web/twin.html"),
        review: resolve(process.cwd(), "web/review.html"),
        strategy: resolve(process.cwd(), "web/strategy.html"),
      },
    },
  },
});
