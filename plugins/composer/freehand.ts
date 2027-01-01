import { useCore } from "@inf.codes/ui-runtime";
import { useLayoutEffect, useRef, useState } from "react";
import { type Choice, freehand } from "./models";
import { permissionKey } from "./permissions";

// Keep full access out of drafts, persistent preferences and paired clients.
// Only existing chats have stable keys. New-chat draft keys are reused, so
// their grant lives in the mounted editor until the first send succeeds.
type Grant = { scope: string; choice: Choice };
const grants = new Map<string, Grant>();

export function useFreehand(
  draftKey: string,
  fresh: boolean,
  runningProvider?: string,
) {
  const { state, selected, error } = useCore();
  const agent = state?.plugins.find(
    (p) => p.id === freehand && p.provider?.id === freehand,
  );
  const machine = permissionKey(state?.identity, selected);
  const scope =
    machine && agent?.enabled && agent.configured
      ? JSON.stringify([machine, agent.version, agent.bindingRevision])
      : undefined;
  const [request, ask] = useState<Grant>();
  const [grant, setGrant] = useState(() =>
    fresh ? undefined : grants.get(draftKey),
  );
  const ready = !runningProvider || runningProvider === freehand;
  const active = ready && !!scope && grant?.scope === scope;
  const live = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (grant && grant.scope !== scope) {
      if (!fresh) grants.delete(draftKey);
      setGrant(undefined);
    }
    if (
      request &&
      (request.scope !== scope || !ready || error || runningProvider)
    )
      ask(undefined);
    live.current = !error && ready ? scope : undefined;
    return () => {
      live.current = undefined;
    };
  }, [scope, ready, error, grant, draftKey, fresh, request, runningProvider]);

  function current() {
    return (
      active &&
      live.current === scope &&
      (fresh || grants.get(draftKey) === grant)
    );
  }
  function transfer(key: string) {
    if (!fresh || !grant || !current()) return;
    grants.set(key, grant);
    setGrant(undefined);
  }
  function save(next?: Grant) {
    if (!fresh) {
      if (next) grants.set(draftKey, next);
      else grants.delete(draftKey);
    }
    ask(undefined);
    setGrant(next);
  }
  function select(choice: Choice) {
    if (!scope || live.current !== scope || choice.provider !== freehand)
      return;
    if (current()) save({ scope, choice });
    else if (!runningProvider) ask({ scope, choice });
  }
  return {
    active,
    choice: active ? grant.choice : undefined,
    current,
    transfer,
    requested: request && request.scope === scope ? request.choice : undefined,
    confirm() {
      if (!scope || live.current !== scope || request?.scope !== scope) return;
      save(request);
    },
    cancel: () => ask(undefined),
    select,
    leave: () => save(),
  };
}
