import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { channelMarker, localeMarker } from "@inf.codes/mobile-bridge";
import { phosphorLicense } from "@inf.codes/ui/lib/icon-license";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const host = process.env.TAURI_DEV_HOST;
const mathNotices = readFileSync(
  new URL("../../plugins/latex/THIRD_PARTY_NOTICES.md", import.meta.url),
  "utf8",
);
const notices = `<!--\n${phosphorLicense}\n\n${mathNotices}\n-->`;
const extension = fileURLToPath(
  new URL("./src/extensions/frame.tsx", import.meta.url),
);
const preview = fileURLToPath(
  new URL("../../plugins/inline-vis/frame.ts", import.meta.url),
);

// All supported WebViews read WOFF2. Don't embed two more copies of every
// font in the phone document. Desktop CSP needs even small fonts as files.
function mathFonts(mobile: boolean): Plugin {
  return {
    name: "inf-katex-fonts",
    enforce: "pre",
    transform: {
      filter: { id: /\/katex\/dist\/katex\.min\.css(?:\?inline)?$/ },
      handler(css, id) {
        // The shared shadow stylesheet needs layout rules only. Register
        // font faces once on the document, where all shadow roots see them.
        const faces = /@font-face\{[^}]*\}/g;
        if (id.endsWith("?inline")) return css.replace(faces, "");
        return css
          .match(faces)
          ?.join("")
          .replace(
            /url\((fonts\/KaTeX_[\w-]+\.woff2)\) format\("woff2"\)[^;}]+/g,
            (_, path) =>
              `url(${path}${mobile ? "" : "?no-inline"}) format("woff2")`,
          );
      },
    },
  };
}

// A single classic script also works in a sandbox without same-origin access
// to ES module imports. Use the same entry in dev and packaged Tauri builds.
function compileFrame(entry: string) {
  return execFileSync(
    "bun",
    [
      "build",
      entry,
      "--target=browser",
      "--format=iife",
      "--minify",
      "--production",
    ],
    { encoding: "utf8", maxBuffer: 2 * 1024 * 1024 },
  );
}

function pluginFrame(entry: string, fileName: string): Plugin {
  return {
    name: fileName,
    configureServer(server) {
      let script = compileFrame(entry);
      server.watcher.add(entry);
      server.watcher.on("change", (path) => {
        if (path === entry) script = compileFrame(entry);
      });
      server.middlewares.use(`/${fileName}`, (_request, response) => {
        response.setHeader("Content-Type", "text/javascript");
        response.end(script);
      });
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName, source: compileFrame(entry) });
    },
  };
}

function inlineScript(code: string) {
  const script = code.replace(/<\/script/gi, "<\\/script");
  const hash = `'sha256-${createHash("sha256").update(script).digest("base64")}'`;
  return { script, hash };
}

// Both native platforms load one self-contained document. No file permissions,
// remote origin, development server, or cleartext network exception is needed.
function mobilePage(): Plugin {
  const frame = inlineScript(compileFrame(extension));
  const vis = inlineScript(compileFrame(preview));
  return {
    name: "inf-mobile-document",
    enforce: "post",
    config() {
      return {
        define: {
          __INF_MOBILE_FRAME__: JSON.stringify(frame),
          __INF_VIS_FRAME__: JSON.stringify(vis),
        },
        build: {
          outDir: "dist-mobile",
          emptyOutDir: false,
          copyPublicDir: false,
          assetsInlineLimit: () => true,
          cssCodeSplit: false,
          modulePreload: false,
          rolldownOptions: { output: { codeSplitting: false } },
        },
      };
    },
    // Vite resolves lazy imports in its own generateBundle hook. The inline
    // document and its CSP digest must use the final, post-processed code.
    generateBundle: {
      order: "post",
      handler(_, bundle) {
        const entries = Object.values(bundle);
        const scripts = entries.filter((item) => item.type === "chunk");
        const css = entries.find((item) => item.fileName.endsWith(".css"));
        if (
          scripts.length !== 1 ||
          !scripts[0].isEntry ||
          css?.type !== "asset" ||
          typeof css.source !== "string"
        )
          this.error(
            "Expected one script and stylesheet for the mobile WebView",
          );
        if (scripts[0].code.includes("__VITE_PRELOAD__"))
          this.error("Unresolved lazy imports in the mobile WebView bundle");
        const entry = inlineScript(scripts[0].code);
        const csp = [
          "default-src 'none'",
          "base-uri 'none'",
          "form-action 'none'",
          "img-src data: blob:",
          "font-src data:",
          "style-src 'unsafe-inline'",
          "frame-src 'self' about:",
          `script-src ${entry.hash} ${frame.hash} ${vis.hash} blob:`,
        ].join("; ");
        const html = `<!doctype html>
<html lang="en" data-system-locale="${localeMarker}" class="dark">
<head>
  <meta charset="utf-8">
  <meta name="inf-channel" content="${channelMarker}">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover">
  <title>inf.codes</title>
  ${notices}
  <style>${css.source}</style>
</head>
<body><div id="root"></div><script type="module">${entry.script}</script></body>
</html>`;
        this.emitFile({
          type: "asset",
          fileName: "page.js",
          source: `module.exports = ${JSON.stringify(html)};\n`,
        });
      },
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    tailwindcss(),
    mathFonts(mode === "mobile"),
    mode === "mobile"
      ? mobilePage()
      : [
          {
            name: "inf-third-party-notices",
            transformIndexHtml: (html) => `${html}\n${notices}`,
          },
          pluginFrame(extension, "inf-plugin-frame.js"),
          pluginFrame(preview, "inf-vis-frame.js"),
        ],
  ],
  resolve: { tsconfigPaths: true },
  clearScreen: false,
  server: {
    host: host || "127.0.0.1",
    port: 1420,
    strictPort: true,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
  },
}));
