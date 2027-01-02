import { resolve } from "node:path";
import {
  getCombinedModifierFlags,
  isClassDeclaration,
  isInterfaceDeclaration,
  isTypeAliasDeclaration,
  ModifierFlags,
} from "typescript/ast";
import {
  API,
  type Checker,
  type Program,
  SignatureKind,
  SymbolFlags,
  type Symbol as TsSymbol,
  TypeFormatFlags,
} from "typescript/async";

const packages = resolve(import.meta.dir, "../../../packages");
const flags =
  TypeFormatFlags.NoTruncation |
  TypeFormatFlags.UseAliasDefinedOutsideCurrentScope |
  TypeFormatFlags.MultilineObjectLiterals;

async function publicClass(checker: Checker, symbol: TsSymbol) {
  const members: string[] = [];
  const constructors = await checker.getSignaturesOfType(
    await checker.getTypeOfSymbol(symbol),
    SignatureKind.Construct,
  );
  for (const signature of constructors) {
    members.push(await checker.signatureToString(signature));
  }
  const type = await checker.getDeclaredTypeOfSymbol(symbol);
  for (const member of await checker.getPropertiesOfType(type)) {
    const node = await member.valueDeclaration?.resolve();
    if (
      !node ||
      member.name.startsWith("#") ||
      getCombinedModifierFlags(node) & ModifierFlags.Private ||
      node.getSourceFile().fileName.endsWith(".d.ts")
    )
      continue;
    const signature = await checker.typeToString(
      await checker.getTypeOfSymbol(member),
      node,
      flags,
    );
    members.push(`${member.name}: ${signature}`);
  }
  return members.join("\n");
}

// Some public APIs use package-local parameter shapes. Print those inline
// without presenting them as additional imports. The UI has two unrelated
// types named Params (client RPC arguments and page navigation arguments).
async function supportingTypes(program: Program, root: string, pkg: string) {
  const files: Record<string, string[]> =
    pkg === "plugin-sdk"
      ? {
          "server.ts": [
            "Handler",
            "QueueCounts",
            "CompanionRequest",
            "CompanionResult",
          ],
          "files.ts": ["GitComparison"],
          "resources.ts": ["SecretRef", "AttachmentField"],
          "acp.ts": ["Agent"],
          "tools.ts": ["Model", "Models"],
        }
      : {
          "index.tsx": ["ViewAPI", "Session", "Contribution"],
          "page-definitions.ts": [
            "NavigationAPI",
            "Page",
            "MenuItem",
            "Params",
            "Route",
            "Definitions",
          ],
          "client.ts": ["Connection", "Params"],
          "updates.ts": ["Release", "Listing", "Row", "Edit"],
          "isolated/surface.tsx": ["Glyph"],
          "metadata.ts": ["MetadataCache"],
          "navigation.tsx": ["PageHistory", "Panel"],
        };
  const types = new Map<string, string>();
  const checker = program.getProject().checker;
  for (const [file, names] of Object.entries(files)) {
    const source = await program.getSourceFile(resolve(root, "src", file));
    if (!source) throw Error(`Missing SDK module ${file}`);
    for (const node of source.statements) {
      if (
        !isTypeAliasDeclaration(node) &&
        !isInterfaceDeclaration(node) &&
        !isClassDeclaration(node)
      )
        continue;
      if (!node.name || !names.includes(node.name.getText())) continue;
      const name = node.name.getText();
      const key =
        name === "Params" && file === "client.ts" ? "ClientParams" : name;
      if (isClassDeclaration(node)) {
        const symbol = await checker.getSymbolAtLocation(node.name);
        if (symbol)
          types.set(
            key,
            `class ${name} {\n${await publicClass(checker, symbol)}\n}`,
          );
      } else {
        types.set(
          key,
          node
            .getText()
            .replace(/^export /, "")
            .replace(/^type Params /, `type ${key} `),
        );
      }
    }
  }
  return (name: string, signature: string) => {
    const parts = [
      ["Client", "useCore", "Transport"].includes(name)
        ? signature.replace(/\bParams\b/g, "ClientParams")
        : signature,
    ];
    const used = new Set<string>();
    for (const part of parts) {
      for (const match of part.matchAll(/\b[A-Z]\w*\b/g)) {
        const key = match[0];
        const extra = types.get(key);
        if (!extra || used.has(key)) continue;
        used.add(key);
        parts.push(extra);
      }
    }
    return parts.join("\n\n");
  };
}

// Use the workspace compiler and each package's own resolution rules. The
// standalone documentation image only needs the resulting JSON snapshot.
export async function readReference() {
  const api = new API();
  const result: Record<string, Record<string, string>> = { ctx: {} };
  try {
    for (const pkg of ["plugin-sdk", "ui-runtime"]) {
      const root = resolve(packages, pkg);
      const config = await api.parseConfigFile(resolve(root, "tsconfig.json"));
      const program = await api.createProgram(config.fileNames, config.options);
      const checker = program.getProject().checker;
      const describe = await supportingTypes(program, root, pkg);
      const { exports } = await Bun.file(resolve(root, "package.json")).json();
      const entries: string[] = [
        ...new Set<string>(
          typeof exports === "string" ? [exports] : Object.values(exports),
        ),
      ];
      for (const entry of entries.sort()) {
        const name =
          pkg === "ui-runtime" ? pkg : entry.split("/").at(-1)?.split(".")[0];
        const file = await program.getSourceFile(resolve(root, entry));
        const mod =
          file && (await checker.getSymbolOfSourceFile(file.fileName));
        if (!mod || !name) throw Error(`Unresolved SDK entry ${entry}`);
        const section: Record<string, string> = {};
        result[name] = section;
        for (const item of await checker.getExportsOfModule(mod)) {
          const symbol =
            item.flags & SymbolFlags.Alias
              ? await checker.getAliasedSymbol(item)
              : item;
          const node = await symbol.declarations[0]?.resolve();
          if (!node) throw Error(`Missing declaration for ${item.name}`);
          if (item.name === "PluginContext") {
            const type = await checker.getDeclaredTypeOfSymbol(symbol);
            for (const group of await checker.getPropertiesOfType(type)) {
              const members = await checker.getPropertiesOfType(
                await checker.getTypeOfSymbol(group),
              );
              for (const member of members) {
                const key = `ctx.${group.name}.${member.name}`;
                result.ctx[key] = describe(
                  key,
                  await checker.typeToString(
                    await checker.getTypeOfSymbol(member),
                    file,
                    flags,
                  ),
                );
              }
            }
          }
          if (symbol.flags & SymbolFlags.Class) {
            section[item.name] = await publicClass(checker, symbol);
          } else if (item.name === "Area" || item.name === "PluginContext") {
            section[item.name] = await checker.typeToString(
              await checker.getDeclaredTypeOfSymbol(symbol),
              node,
              flags | TypeFormatFlags.InTypeAlias,
            );
          } else if (symbol.flags & SymbolFlags.Type) {
            section[item.name] = node.getText();
          } else {
            section[item.name] = await checker.typeToString(
              await checker.getTypeOfSymbol(symbol),
              node,
              flags,
            );
          }
          section[item.name] = describe(item.name, section[item.name]);
        }
      }
    }
    return result;
  } finally {
    await api.close();
  }
}

if (import.meta.main) {
  const data = await readReference();
  await Bun.write(
    resolve(import.meta.dir, "../lib/api.generated.json"),
    `${JSON.stringify(data, null, 2)}\n`,
  );
}
