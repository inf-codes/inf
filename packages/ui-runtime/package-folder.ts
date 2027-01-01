import { mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { packIsolated } from "./isolated-pack";

const [folder, output, extra] = Bun.argv.slice(2);
if (!folder || !output || extra)
  throw Error("Pass a source folder and a separate output folder");
const sdk: Record<string, string> = {};
for (const name of ["server", "files", "resources"])
  sdk[name] = await Bun.file(
    resolve(import.meta.dir, "../plugin-sdk/src", `${name}.ts`),
  ).text();
const packageText = await packIsolated(resolve(folder), sdk);
const file = resolve(output, "isolated.json");
mkdirSync(resolve(output), { recursive: true });
if (
  realpathSync(output) === realpathSync(folder) ||
  readdirSync(output).some((name) => name.endsWith(".json"))
)
  throw Error("Choose a separate output directory without other JSON packages");
writeFileSync(file, packageText, { flag: "wx" });
console.log(file);
