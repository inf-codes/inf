import { realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Scanner } from "@tailwindcss/oxide";
import postcss from "postcss";
import { compile } from "tailwindcss";

const defaults = await Bun.file(
  fileURLToPath(import.meta.resolve("tailwindcss/theme.css")),
).text();
const theme = await Bun.file(join(import.meta.dir, "theme.css")).text();
const uiFolder = join(import.meta.dir, "../ui");
const preflight = await Bun.file(
  fileURLToPath(import.meta.resolve("tailwindcss/preflight.css")),
).text();
const animations = await Bun.file(
  Bun.resolveSync("tw-animate-css", uiFolder),
).text();
const editor = await Bun.file(
  Bun.resolveSync("prosemirror-view/style/prosemirror.css", uiFolder),
).text();

// Desktop and Expo load the same offline Latin and Cyrillic font subsets.
// Keep @font-face weights and unicode ranges synchronized with packages/ui.
async function fontStyles() {
  const path = Bun.resolveSync(
    "@fontsource-variable/geist/index.css",
    uiFolder,
  );
  let css = await Bun.file(path).text();
  for (const [url, file] of css.matchAll(
    /url\(\.\/(files\/[\w-]+\.woff2)\)/g,
  )) {
    const bytes = await Bun.file(join(dirname(path), file)).bytes();
    css = css.replace(
      url,
      `url(data:font/woff2;base64,${Buffer.from(bytes).toString("base64")})`,
    );
  }
  return css;
}

const globalStyles = postcss.parse(
  await Bun.file(join(uiFolder, "src/styles/globals.css")).text(),
);
const tokens = globalStyles.nodes
  .filter(
    (n) =>
      n.type === "atrule" &&
      ["theme", "custom-variant", "utility"].includes(n.name),
  )
  .map((n) => n.toString() + (n.type === "atrule" && !n.nodes ? ";" : ""))
  .join("\n");
const shadcn = await Bun.file(
  Bun.resolveSync("shadcn/tailwind.css", uiFolder),
).text();
const baseTheme = `@layer theme,base,ui-base,components,controls,utilities;
@layer theme { ${defaults} }
${tokens}
${animations}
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

// Tailwind can put responsive utilities inside a grouping rule. Leaving
// those unscoped lets a later view's sm: padding overwrite lg: in another.
function scopeUtilities(css: postcss.Root, name: string, scope: string) {
  css.walkAtRules("layer", (layer) => {
    if (layer.params !== name) return;
    layer.walkRules((rule) => {
      if (!rule.selector.startsWith(".")) return;
      // Preserve the inner selector of a nested variant.
      let parent = rule.parent;
      while (parent?.type === "atrule" && parent !== layer)
        parent = parent.parent;
      if (parent !== layer) return;
      rule.selector = `:where(${scope})${rule.selector}`;
    });
  });
}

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
      ${preflight}
      ${themes}\n${mascot}
    }
    ${editor}
    ${common}
    @layer controls { @tailwind utilities; }`,
    { base: uiFolder },
  );
  const css = postcss.parse(compiler.build(scanner.scan()));
  scopeUtilities(css, "controls", "[data-slot],[data-slot] *");
  return [await fontStyles(), css.toString()].join("\n");
}

// Only built-in views may name a shared workspace component with @source.
// Never scan the host, another package tree or previous build outputs.
export async function stylesheet(dir: string, style: string, id: string) {
  const path = join(dir, style);
  const css = await Bun.file(path).text();
  const compiler = await compile(
    `
    ${baseTheme}
    ${css.replace("@tailwind utilities;", "@layer utilities { @tailwind utilities; }")}
  `,
    { base: dir },
  );
  const shared =
    dirname(dir) === join(import.meta.dir, "../../plugins")
      ? compiler.sources.map(({ pattern, negated }) => {
          const file = join(dir, pattern);
          if (
            negated ||
            !/^\.\.\/[a-z0-9-]+\/[\w-]+\.tsx$/.test(pattern) ||
            realpathSync(file) !== file
          )
            throw Error("Expected an explicit workspace component in @source");
          return {
            base: dirname(file),
            pattern: basename(file),
            negated: false,
          };
        })
      : [];
  const scanner = new Scanner({
    sources: [
      { base: dir, pattern: "**/*.{tsx,ts,jsx,js}", negated: false },
      { base: dir, pattern: "**/{node_modules,dist}/**", negated: true },
      ...shared,
    ],
  });
  const root = postcss.parse(compiler.build(scanner.scan()));
  scopeUtilities(
    root,
    "utilities",
    `[data-inf-view="${id}"],[data-slot="native-select-wrapper"]:has(>[data-inf-view="${id}"])`,
  );
  return root.toString();
}
