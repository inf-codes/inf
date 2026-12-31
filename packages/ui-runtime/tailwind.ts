import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Scanner } from "@tailwindcss/oxide";
import postcss from "postcss";
import { compile } from "tailwindcss";

const defaults = await Bun.file(
  fileURLToPath(import.meta.resolve("tailwindcss/theme.css")),
).text();
const theme = await Bun.file(join(import.meta.dir, "theme.css")).text();
const uiFolder = join(import.meta.dir, "../ui");
const globalStyles = postcss.parse(
  await Bun.file(join(uiFolder, "src/styles/globals.css")).text(),
);
const tokens = globalStyles.nodes
  .filter(
    (n) => n.type === "atrule" && ["theme", "custom-variant"].includes(n.name),
  )
  .map((n) => n.toString() + (n.type === "atrule" && !n.nodes ? ";" : ""))
  .join("\n");
const shadcn = await Bun.file(
  Bun.resolveSync("shadcn/tailwind.css", uiFolder),
).text();
const baseTheme = `@layer theme,base,ui-base,components,controls,utilities;
@layer theme { ${defaults} }
${tokens}
${shadcn}
${theme}`;

export const componentNames = new Set(
  Array.from(
    (await Bun.file(join(import.meta.dir, "src/controls.ts")).text()).matchAll(
      /from "(@inf\.codes\/ui\/(?:components|agents)\/[\w/-]+)"/g,
    ),
    (m) => m[1],
  ),
);

// Keep shared component rules below each view's utilities. The app supplies
// the same token roles as packages/ui without pulling in web-only assets.
export async function sharedStyles() {
  const themes = await Bun.file(join(uiFolder, "src/styles/themes.css")).text();
  const mascot = await Bun.file(join(uiFolder, "src/styles/mascot.css")).text();
  const common = globalStyles.nodes
    .filter(
      (n) =>
        n.type === "atrule" &&
        n.name === "layer" &&
        !n.toString().includes(".inf-mark"),
    )
    // View bundles load after ui.css and can reset borders in their base
    // layer. Keep the shared shadcn defaults after those resets and before
    // explicit component colors and Tailwind utilities.
    .map((n) =>
      n.type === "atrule" && n.params === "base"
        ? n.clone({ params: "ui-base" })
        : n,
    )
    .join("\n");
  const scanner = new Scanner({
    sources: [
      {
        base: join(uiFolder, "src/beui/components"),
        pattern: "{agents,motion}/**/*.tsx",
        negated: false,
      },
      ...Array.from(componentNames)
        .filter((name) => name.startsWith("@inf.codes/ui/components/"))
        .map((name) => ({
          base: join(uiFolder, "src/components"),
          pattern: name.split("/").at(-1) + ".tsx",
          negated: false,
        })),
    ],
  });
  const compiler = await compile(
    `${baseTheme}
    @layer base {
      /* Tailwind's box and border preflight, once for every view and portal. */
      *, ::before, ::after, ::backdrop, ::file-selector-button {
        box-sizing: border-box;
        border: 0 solid;
      }
      ${themes}\n${mascot}
    }
    ${common}
    @layer controls { @tailwind utilities; }`,
    { base: uiFolder },
  );
  const css = postcss.parse(compiler.build(scanner.scan()));
  css.walkAtRules("layer", (layer) => {
    if (layer.params !== "controls") return;
    layer.each((rule) => {
      if (rule.type === "rule" && rule.selector.startsWith("."))
        rule.selector = `:where([data-slot],[data-slot] *)${rule.selector}`;
    });
  });
  return css.toString();
}

// A release is built in isolation. Never scan the host, another package or
// previous build outputs for classes that could end up in the signed CSS.
export async function stylesheet(dir: string, style: string, id: string) {
  const path = join(dir, style);
  const css = await Bun.file(path).text();
  const scanner = new Scanner({
    sources: [
      { base: dir, pattern: "**/*.{tsx,ts,jsx,js}", negated: false },
      { base: dir, pattern: "**/{node_modules,dist}/**", negated: true },
    ],
  });
  const compiler = await compile(
    `
    ${baseTheme}
    ${css.replace("@tailwind utilities;", "@layer utilities { @tailwind utilities; }")}
  `,
    { base: dir },
  );
  const root = postcss.parse(compiler.build(scanner.scan()));
  root.walkAtRules("layer", (layer) => {
    if (layer.params !== "utilities") return;
    layer.each((rule) => {
      if (rule.type === "rule" && rule.selector.startsWith("."))
        rule.selector = `:where([data-inf-view="${id}"],[data-slot="native-select-wrapper"]:has(>[data-inf-view="${id}"]))${rule.selector}`;
    });
  });
  return root.toString();
}
