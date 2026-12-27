import { type AppState, isObject, type Json } from "@inf.codes/plugin-sdk";
import { pluginId, readSettings, type Settings } from "./limits";

function activity(providers: Json | undefined) {
  let running = 0;
  let queued = 0;
  if (isObject(providers) && isObject(providers.turns)) {
    for (const turn of Object.values(providers.turns)) {
      if (!isObject(turn) || turn.forkOf) continue;
      if (turn.status === "queued") queued++;
      if (
        turn.status === "running" ||
        turn.status === "waiting" ||
        turn.status === "cancelling"
      )
        running++;
    }
  }
  return { running, queued };
}

// Use the last snapshot for disconnected machines, but only write to a live
// replica of the newest configuration. Prefer the same writer on every client.
export function limitsView(
  state: AppState,
  confirmed?: { id: string; config: Settings },
) {
  const ids = Object.keys(state.nodes).sort();
  const sources = ids.flatMap((id) => {
    const { online, snapshot } = state.nodes[id];
    const config = readSettings(snapshot?.plugins[pluginId]);
    return config ? [{ id, online, config }] : [];
  });
  // A successful RPC can arrive before the corresponding network snapshot.
  if (confirmed && state.nodes[confirmed.id])
    sources.push({ ...confirmed, online: state.nodes[confirmed.id].online });
  sources.sort(
    (a, b) =>
      b.config.revision - a.config.revision ||
      (a.config.writer < b.config.writer
        ? 1
        : a.config.writer > b.config.writer
          ? -1
          : 0) ||
      Number(b.online) - Number(a.online),
  );
  const source = sources[0];
  if (!source) return;
  const { config } = source;
  const hosts = ids.map((id) => {
    const { online, snapshot } = state.nodes[id];
    const data = snapshot?.plugins[pluginId];
    const cpu = isObject(data) ? data.availableParallelism : undefined;
    const capacity =
      typeof cpu === "number" && Number.isSafeInteger(cpu) && cpu > 0
        ? cpu
        : null;
    const override = config.overrides.get(id) ?? null;
    return {
      id,
      online,
      capacity,
      override,
      effective: Math.min(config.maxRunning, override ?? capacity ?? 1),
      ...activity(snapshot?.plugins.providers),
    };
  });
  return {
    target: source.online ? source.id : undefined,
    coordinator: ids[0],
    hosts,
    config,
  };
}
