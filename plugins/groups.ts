import { isObject, type Json, type NetworkView } from "@inf.codes/plugin-sdk";

export function publishedScope(settings: Json | undefined) {
  const scope = isObject(settings) ? settings.scope : undefined;
  return typeof scope === "string" && /^[a-f0-9]{64}$/.test(scope)
    ? scope
    : undefined;
}

/** Resolve a group once per node, including offline owners with a snapshot. */
export function groupScopes(view: NetworkView) {
  const owners = new Map<string, string>();
  for (const [node, source] of Object.entries(view.nodes)) {
    const scope = publishedScope(source.snapshot?.plugins.settings);
    if (scope) owners.set(node, scope);
  }
  // An older owner may lack a scope. Only trust a unanimous group, including
  // when the phone has no local node. Keep conflicting views out of either
  // group's drafts and out of the legacy, unscoped model preference.
  const groups = [...new Set(owners.values())];
  const fallback =
    groups.length === 1
      ? groups[0]
      : groups.length || view.phoneId
        ? JSON.stringify([view.local, view.phoneId, ...groups.sort()])
        : "";
  return (nodeId: string) => owners.get(nodeId) ?? fallback;
}
