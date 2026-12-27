import { execFileSync } from "node:child_process";
import process from "node:process";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const host = process.env.TAURI_DEV_HOST;

// A single classic script also works in a sandbox without same-origin access
// to ES module imports. Use the same entry in dev and packaged Tauri builds.
function pluginFrame(): Plugin {
  const fileName = "inf-plugin-frame.js";
  const entry = fileURLToPath(
    new URL("./src/extensions/frame.tsx", import.meta.url),
  );
  const compile = () =>
    execFileSync(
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
  return {
    name: "inf-plugin-frame",
    configureServer(server) {
      let script = compile();
      server.watcher.on("change", (path) => {
        if (path === entry) script = compile();
      });
      server.middlewares.use(`/${fileName}`, (_request, response) => {
        response.setHeader("Content-Type", "text/javascript");
        response.end(script);
      });
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName, source: compile() });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), pluginFrame()],
  resolve: { tsconfigPaths: true },
  clearScreen: false,
  server: {
    host: host || "127.0.0.1",
    port: 1420,
    strictPort: true,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
  },
});
