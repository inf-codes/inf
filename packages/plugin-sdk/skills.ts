import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface Skill {
  name: string;
  description: string;
  body: string;
  method?: string;
}

export interface SkillSource {
  skills?: string[];
  permissions?: string[];
  schemas?: Record<string, unknown>;
  tool?: { name?: string };
  context?: { method: string; selectedOnly?: boolean };
  admission?: { method: string };
  queuePolicy?: { method: string };
}

const grant = "skills.provide";
const maxFile = 20 * 1024;
const hasGrant = (list: unknown) => Array.isArray(list) && list.includes(grant);

export function checkSkills(
  input: SkillSource & {
    entries: { server?: string };
    viewPermissions?: string[];
  },
) {
  if (
    hasGrant(input.viewPermissions) ||
    (!input.entries.server &&
      (input.skills !== undefined || hasGrant(input.permissions)))
  )
    throw Error("Skills and skills.provide belong to a server plugin");
  if (
    typeof input.tool?.name === "string" &&
    input.tool.name.toLowerCase().startsWith("inf_skill_")
  )
    throw Error("The inf_skill_ tool prefix is reserved");
  if (input.skills === undefined && !hasGrant(input.permissions)) return;
  if (
    !hasGrant(input.permissions) ||
    !Array.isArray(input.skills) ||
    !input.skills.length ||
    input.skills.length > 8
  )
    throw Error("Expected skills.provide and 1 to 8 SKILL.md paths");
}

// Use the same portable relative paths on every host. Reject links in all
// components before reading, including directory links and special files.
function readSkill(root: string, path: string) {
  if (typeof path !== "string")
    throw Error("Expected a relative SKILL.md path");
  const parts = path.split("/");
  if (
    parts.at(-1) !== "SKILL.md" ||
    parts.some(
      (part) =>
        !part ||
        part !== part.trim() ||
        part.endsWith(".") ||
        /[\\:\p{Cc}]/u.test(part),
    )
  )
    throw Error(`Invalid relative SKILL.md path: ${path}`);
  let file = root;
  for (const [index, part] of parts.entries()) {
    file = join(file, part);
    const stat = lstatSync(file);
    if (
      index === parts.length - 1
        ? !stat.isFile() || stat.size > maxFile
        : !stat.isDirectory()
    )
      throw Error(
        `Expected a regular SKILL.md up to 20 KiB without symlinks: ${path}`,
      );
  }
  const bytes = readFileSync(file);
  if (bytes.length > maxFile) throw Error(`SKILL.md exceeds 20 KiB: ${path}`);
  try {
    return new TextDecoder("utf-8", { fatal: true })
      .decode(bytes)
      .replaceAll("\r\n", "\n");
  } catch {
    throw Error(`Invalid UTF-8 in ${path}`);
  }
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown, bytes: number): value is string {
  return (
    typeof value === "string" &&
    !!value.trim() &&
    !value.includes("\0") &&
    Buffer.byteLength(value) <= bytes
  );
}

export function isMethodExport(
  input: { methods?: string[] },
  method: unknown,
): method is string {
  return (
    typeof method === "string" &&
    method.length <= 96 &&
    /^[a-zA-Z][\w-]*(?:\.[a-zA-Z][\w-]*)*$/.test(method) &&
    !/^(?:provider\.|worker\.|tool\.run$|peer\.handle$)/.test(method) &&
    Array.isArray(input.methods) &&
    input.methods.includes(method)
  );
}

function publicMethod(
  input: SkillSource & { methods: string[] },
  method: unknown,
): method is string {
  if (
    input.tool ||
    !isMethodExport(input, method) ||
    method === input.context?.method ||
    method === input.admission?.method ||
    method === input.queuePolicy?.method ||
    !object(input.schemas) ||
    !Object.hasOwn(input.schemas, method)
  )
    return false;
  const schema = input.schemas[method];
  return (
    object(schema) &&
    schema.type === "object" &&
    schema.additionalProperties === false &&
    object(schema.properties)
  );
}

export function compileSkills(
  root: string,
  input: SkillSource & { methods: string[] },
) {
  const names = new Set<string>();
  return input.skills?.map((path): Skill => {
    const source = readSkill(root, path);
    const parts = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)([\s\S]*)$/.exec(
      source,
    );
    if (!parts) throw Error(`Missing YAML frontmatter in ${path}`);
    const [, yaml, body] = parts;
    let fields: unknown;
    try {
      fields = Bun.YAML.parse(yaml);
    } catch {
      throw Error(`Invalid YAML frontmatter in ${path}`);
    }
    if (!object(fields)) throw Error(`Expected YAML fields in ${path}`);
    const { name, description, method } = fields;
    if (
      typeof name !== "string" ||
      !/^[a-z][a-z0-9-]{0,39}$/.test(name) ||
      names.has(name)
    )
      throw Error(`Invalid or duplicate skill name in ${path}`);
    names.add(name);
    if (!text(description, 512))
      throw Error(
        `Expected a non-empty description up to 512 bytes in ${path}`,
      );
    if (!text(body, 16 * 1024))
      throw Error(`Expected a non-empty Markdown body up to 16 KiB in ${path}`);
    // SKILL.md may include compatibility metadata for other tools. Only
    // these four fields are part of the server contract.
    const skill: Skill = {
      name,
      description: description.trim(),
      body: body.trimEnd(),
    };
    if (method !== undefined) {
      if (!publicMethod(input, method))
        throw Error(
          `Expected an exported RPC method with an input schema on a plugin without a tool in ${path}`,
        );
      skill.method = method;
    }
    return skill;
  });
}
