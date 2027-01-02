import {
  type Network,
  type Snapshot,
  useCore,
  useI18n,
} from "@inf.codes/ui-runtime";
import { useEffect, useMemo, useState } from "react";
import { useDeviceNames } from "../../packages/ui-runtime/src/device-names";
import { catalogScopes, readCatalog } from "./catalog";
import {
  type Agent,
  type Computer,
  type Mention,
  resolveMentions,
  type Target,
  targetKey,
  tokens,
} from "./mentions";
import { freehand, notes } from "./models";

export const control = "inf.inf-control";

type Host = Pick<Snapshot, "identity" | "plugins">;
type Core = ReturnType<typeof useCore>;
type Peer = {
  deviceId: string;
  fingerprint: string;
  online: boolean;
  displayName?: string;
};

function supported(plugins: Snapshot["plugins"]) {
  return plugins.some(
    (p) =>
      p.id === control && p.enabled !== false && p.methods?.includes("prepare"),
  );
}

async function agents(
  host: Host,
  query: Core["query"],
  metadata: Core["metadata"],
  computer?: Computer,
) {
  const keys = new Map(catalogScopes({ state: host, metadata }).keys);
  const rows = await Promise.all(
    host.plugins.map(async (plugin): Promise<Agent[]> => {
      const p = plugin.provider;
      // Automatic subchats run read-only. Freehand requires a fresh, per-message grant.
      if (
        !p ||
        p.id !== plugin.id ||
        p.id === notes ||
        p.id === freehand ||
        plugin.enabled === false ||
        plugin.configured === false
      )
        return [];
      const agent: Agent = {
        kind: "agent",
        providerId: p.id,
        provider: p.name,
        name: p.name,
        computer,
      };
      const key = keys.get(p.id);
      if (!key) return [agent];
      const catalog = await readCatalog(metadata, query, key, p.id).catch(
        () => undefined,
      );
      const models = catalog?.models ?? [];
      return [
        agent,
        ...models.flatMap(({ id, name }) =>
          typeof id === "string" &&
          id &&
          typeof name === "string" &&
          name.trim()
            ? [{ ...agent, model: id, name }]
            : [],
        ),
      ];
    }),
  );
  return [...new Map(rows.flat().map((a) => [targetKey(a), a])).values()];
}

// Resolve against the computer hosting the parent, including on a phone.
// Catalog reads are pinned to a device and never switch the open chat.
export function useMentions(text: string, saved?: Mention[]) {
  const { state, query, metadata, local, selected, error } = useCore();
  const names = useDeviceNames();
  const { t: tr } = useI18n("ui");
  const active =
    !!state && !error && supported(state.plugins) && /(?:^|\s)@/.test(text);
  const scope = active
    ? JSON.stringify({
        identity: state.identity,
        plugins: state.plugins
          .filter((p) => p.provider)
          .map(
            ({
              id,
              provider,
              version,
              enabled,
              configured,
              bindingRevision,
            }) => ({
              id,
              provider,
              version,
              enabled,
              configured,
              bindingRevision,
            }),
          ),
      })
    : "";
  const [results, setResults] = useState<{
    scope: string;
    rows: Target[];
    pending: Set<string>;
  }>();
  useEffect(() => {
    if (!scope) {
      setResults(undefined);
      return;
    }
    const host: Host = JSON.parse(scope);
    let live = true;
    const { deviceId, networkId } = host.identity;
    const current: Computer = {
      kind: "computer",
      id: deviceId,
      name: names.get(deviceId) ?? deviceId,
      current: true,
      online: true,
    };
    let rows: Target[] = [current];
    const pending = new Set(["host", "devices"]);
    const publish = () => {
      if (live) setResults({ scope, rows, pending: new Set(pending) });
    };
    function accept(key: string, items: Target[]) {
      rows = [...rows, ...items];
      pending.delete(key);
      publish();
    }
    publish();
    void agents(host, query, metadata)
      .catch(() => [])
      .then((items) => accept("host", items));
    async function others() {
      const [network, peers] = await Promise.all([
        local<Network>("network.list", {}),
        query<Peer[]>("plugin.call", {
          plugin: control,
          method: "computers",
          params: {},
        }),
      ]);
      // The phone holds no local Core identity. The selected computer is
      // authoritative for the membership and the fingerprint used for send.
      if (
        !live ||
        (!network.mobile && network.networkId !== networkId) ||
        !Array.isArray(peers)
      )
        return [];
      const devices = peers.map(
        ({ deviceId: id, displayName, fingerprint, online }): Computer => ({
          kind: "computer",
          id,
          fingerprint,
          online,
          current: false,
          name: names.get(id) ?? displayName ?? id,
        }),
      );
      for (const computer of devices) {
        if (!computer.online) continue;
        const remote: Core["query"] = (method, params) =>
          computer.id === network.deviceId && !network.mobile
            ? local(method, params)
            : local("network.call", { peer: computer.id, method, params });
        const key = "peer/" + computer.id;
        pending.add(key);
        void remote<Snapshot["plugins"]>("plugins.list", {})
          .then(async (plugins) => {
            if (!live || !Array.isArray(plugins) || !supported(plugins))
              return [];
            const identity = {
              deviceId: computer.id,
              networkId,
              nodeId: JSON.stringify([
                "peer",
                computer.id,
                computer.fingerprint,
              ]),
            };
            return agents({ identity, plugins }, remote, metadata, computer);
          })
          .catch(() => [])
          .then((items) => accept(key, items));
      }
      return devices;
    }
    void others()
      .catch(() => [])
      .then((items) => accept("devices", items));
    return () => {
      live = false;
    };
  }, [scope, local, query, metadata, names, selected]);
  return useMemo(() => {
    const current = results?.scope === scope ? results : undefined;
    const targets = current?.rows ?? [];
    const resolved = resolveMentions(text, targets, saved, tr);
    const pending =
      active &&
      !!tokens(text).length &&
      (!current ||
        current.pending.has("host") ||
        current.pending.has("devices") ||
        resolved.mentions.some(
          ({ target }) =>
            target.kind === "computer" &&
            current.pending.has("peer/" + target.id),
        ));
    return {
      ...resolved,
      targets,
      active,
      pending,
      problem: pending ? tr("Checking available agents…") : resolved.problem,
    };
  }, [scope, active, results, text, saved, tr]);
}
