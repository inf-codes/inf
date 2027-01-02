import type { Snapshot } from "../client";
import type { Params } from "../page-definitions";
import type { ViewManifest } from "../updates";

export type RecordValue = Record<string, unknown>;
export function record(value: unknown): value is RecordValue {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
export function check(value: unknown): asserts value {
  if (!value) throw Error("Invalid isolated plugin request");
}
export function validSlot(name: unknown): name is string {
  return (
    typeof name === "string" &&
    name.length <= 101 &&
    /^[a-zA-Z][\w-]*(\.[a-zA-Z][\w-]*)*\/v[1-9]\d{0,2}$/.test(name) &&
    !/^(?:app\.root|ui\.navigation|ui\.page)\//.test(name)
  );
}
export function validParams(input: unknown): input is Params {
  return (
    record(input) &&
    Object.keys(input).length <= 16 &&
    Object.entries(input).every(
      ([key, value]) =>
        /^[a-zA-Z][\w-]{0,63}$/.test(key) &&
        (typeof value === "string"
          ? value.length <= 4096
          : Number.isFinite(value)),
    )
  );
}

const reads = [
  "identity.read",
  "chats.read",
  "messages.read",
  "projects.read",
  "workspaces.read",
  "turns.read",
];
function strings(value: unknown, limit: number): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= 32 &&
    new Set(value).size === value.length &&
    value.every((s) => typeof s === "string" && s.length <= limit)
  );
}

// A connected computer is not a publisher. Recheck the protocol and pick only
// display fields here, even when the host already validated its local import.
export function isolatedManifest(value: unknown, id: string): ViewManifest {
  check(
    record(value) &&
      value.id === id &&
      typeof id === "string" &&
      /^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)+$/.test(id) &&
      id.length <= 96 &&
      !id.startsWith("inf.") &&
      typeof value.version === "string" &&
      /^(0|[1-9]\d{0,7})(\.(0|[1-9]\d{0,7})){2}$/.test(value.version) &&
      record(value.requires) &&
      value.requires.uiApi === "^1.0.0" &&
      strings(value.requires.slots, 101) &&
      value.requires.slots.every(validSlot) &&
      strings(value.permissions, 200),
  );
  const result: ViewManifest = {
    id,
    version: value.version,
    permissions: value.permissions,
    requires: { uiApi: value.requires.uiApi, slots: value.requires.slots },
  };
  if (value.unified === true) {
    check(
      strings(value.serverPermissions, 96) &&
        value.serverPermissions.every((s) =>
          [
            "db.own",
            "values.own",
            "chats.read",
            "messages.read",
            "turns.read",
          ].includes(s),
        ),
    );
    result.unified = true;
    result.serverPermissions = value.serverPermissions;
  } else
    check(value.unified === undefined && value.serverPermissions === undefined);
  for (const grant of result.permissions) {
    const prefix = `rpc:${id}/`;
    check(
      reads.includes(grant) ||
        grant === "composer.insertText" ||
        (result.unified &&
          grant.startsWith(prefix) &&
          /^[a-zA-Z][\w.-]*$/.test(grant.slice(prefix.length))),
    );
  }
  if (value.icon !== undefined) {
    check(
      typeof value.icon === "string" && /^ph:[a-z0-9-]{1,80}$/.test(value.icon),
    );
    result.icon = value.icon;
  }
  for (const key of [
    "name",
    "description",
    "usage",
    "author",
    "category",
  ] as const) {
    const field = value[key];
    if (typeof field === "string" && field.length <= 2048) result[key] = field;
  }
  if (strings(value.keywords, 80)) result.keywords = value.keywords;
  return result;
}

export async function readIsolated(
  input: unknown,
  manifest: ViewManifest,
  digest: string,
) {
  check(
    typeof input === "string" &&
      input.length <= 1024 * 1024 &&
      /^[a-f0-9]{64}$/.test(digest),
  );
  const bytes = new TextEncoder().encode(input);
  check(bytes.length <= 1024 * 1024);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  check(
    Array.from(hash, (n) => n.toString(16).padStart(2, "0")).join("") ===
      digest,
  );
  const item: unknown = JSON.parse(input);
  check(
    record(item) &&
      typeof item.js === "string" &&
      item.js.length > 0 &&
      typeof item.css === "string" &&
      (manifest.unified
        ? typeof item.serverDigest === "string" &&
          /^[a-f0-9]{64}$/.test(item.serverDigest)
        : item.serverDigest === undefined),
  );
  check(
    JSON.stringify(isolatedManifest(item.manifest, manifest.id)) ===
      JSON.stringify(manifest),
  );
  return { js: item.js, css: item.css };
}

const chat = ({
  id,
  title,
  workspaceId,
  revision,
  pinned,
  archived,
  createdAt,
  updatedAt,
  parentChatId,
}: Snapshot["chats"][number]) => ({
  id,
  title,
  workspaceId,
  revision,
  pinned,
  archived,
  createdAt,
  updatedAt,
  parentChatId,
});
const message = ({
  id,
  text,
  role,
  chatId,
  turnId,
}: Snapshot["messages"][number]) => ({ id, text, role, chatId, turnId });
const turn = ({
  id,
  chatId,
  status,
  providerId,
  createdAt,
}: Snapshot["turns"][number]) => ({
  id,
  chatId,
  status,
  providerId,
  createdAt,
});
const project = ({ id, name, path }: Snapshot["projects"][number]) => ({
  id,
  name,
  path,
});
const workspace = ({
  id,
  path,
  projectId,
  isWorktree,
}: Snapshot["workspaces"][number]) => ({ id, path, projectId, isWorktree });

// Do not forward the client, the raw snapshot, React nodes, drafts, callbacks,
// attachments, provider activities or fields added by future host versions.
export function projectState(source: Snapshot, grants: Set<string>) {
  const { identity } = source;
  return {
    identity: grants.has("identity.read")
      ? {
          nodeId: identity.nodeId,
          deviceId: identity.deviceId,
          networkId: identity.networkId,
        }
      : undefined,
    projects: grants.has("projects.read") ? source.projects.map(project) : [],
    workspaces: grants.has("workspaces.read")
      ? source.workspaces.map(workspace)
      : [],
    chats: grants.has("chats.read") ? source.chats.map(chat) : [],
    turns: grants.has("turns.read") ? source.turns.map(turn) : [],
    messages: grants.has("messages.read") ? source.messages.map(message) : [],
  };
}

export function projectContext(
  name: string,
  context: RecordValue,
  grants: Set<string>,
  owner: string,
) {
  if (name.startsWith("ui.page/"))
    return {
      active: context.active === true,
      params: validParams(context.params) ? context.params : {},
    };
  const data: RecordValue = {};
  function include<T extends object>(
    field: string,
    projectValue: (item: T) => unknown,
  ) {
    const value = context[field];
    if (grants.has(`${field}s.read`) && record(value))
      data[field] = projectValue(value as T);
  }
  include("chat", chat);
  include("turn", turn);
  include("message", message);
  include("workspace", workspace);
  include("project", project);
  if (name === "chat.selection.actions/v1" && grants.has("messages.read")) {
    for (const key of [
      "text",
      "quotation",
      "chatId",
      "turnId",
      "messageId",
      "role",
    ])
      if (typeof context[key] === "string") data[key] = context[key];
  }
  if (
    grants.has("composer.insertText") &&
    typeof context.insertText === "function"
  ) {
    data.insertText = true;
    data.canCompose = context.canCompose === true;
  }
  if (grants.has("chats.read") && typeof context.openChat === "function")
    data.openChat = true;
  if (typeof context.openSidebar === "function") data.openSidebar = true;
  if (
    name === "chat.selection.actions/v1" &&
    typeof context.dismiss === "function"
  )
    data.dismiss = true;
  if (
    record(context.bottomPanel) &&
    typeof context.bottomPanel.show === "function"
  )
    data.bottomPanel = {
      active: context.bottomPanel.active === owner ? owner : undefined,
    };
  if (
    record(context.rightPanel) &&
    typeof context.rightPanel.show === "function"
  )
    data.rightPanel = {
      active: context.rightPanel.active === owner ? owner : undefined,
      compact: context.rightPanel.compact === true,
    };
  return data;
}
