import { join, resolve } from "node:path";

const out = join(import.meta.dir, "dist");
const root = resolve(import.meta.dir, "../..");
const build = Bun.spawnSync(["bun", "packages/ui-runtime/build.ts"], {
  cwd: root,
  env: { ...process.env, INF_VIEW_DIST: out },
});
if (build.exitCode) throw Error(build.stderr.toString());

const read = (path: string) => Bun.file(join(out, path)).text();
let html = await read("index.html");
for (const [tag, file] of html.matchAll(
  /<script defer src="\.\/([\w.-]+\.js)"><\/script>/g,
)) {
  const script = await read(file);
  html = html.replace(
    tag,
    () => `<script>${script.replace(/<\/script/gi, "<\\/script")}</script>`,
  );
}
for (const [tag, file, id] of html.matchAll(
  /<link rel="stylesheet" href="\.\/([\w.-]+\.css)" data-view="([\w.-]+)">/g,
)) {
  const css = await read(file);
  html = html.replace(
    tag,
    () =>
      `<style data-view="${id}">${css.replace(/<\/style/gi, "<\\/style")}</style>`,
  );
}
// Inline scripts run after the root container has been parsed. No network assets.
const scripts = html.match(/<script>[\s\S]*?<\/script>/g) ?? [];
html = html
  .replace(/<script>[\s\S]*?<\/script>/g, "")
  .replace("</body>", () => scripts.join("") + "</body>");
html = html.replace(
  "<head>",
  `<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'">`,
);
if (!scripts.length || html.includes('src="./'))
  throw Error("Incomplete mobile WebView bundle");
await Bun.write(join(out, "workbench.json"), JSON.stringify({ html }));
