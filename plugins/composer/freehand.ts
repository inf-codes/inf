import { useCore } from "@inf.codes/ui-runtime";
import { useLayoutEffect, useRef, useState } from "react";
import { freehand } from "./models";
import { permissionKey } from "./permissions";

/** Optional control for the trusted Freehand view in composer.actions/v1. */
export interface FreehandControl {
  scope: string;
  device: string;
  active: boolean;
  disabled: boolean;
  mounted(visible: boolean): void;
  change(enabled: boolean): void;
}

// Keep full access out of drafts, persistent preferences and paired clients.
// Only existing chats have stable keys. New-chat draft keys are reused, so
// their grant lives in the mounted editor until the first send succeeds.
const grants = new Map<string, string>();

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
  const [visible, mounted] = useState(false);
  const [grant, setGrant] = useState(() =>
    fresh ? undefined : grants.get(draftKey),
  );
  const ready = visible && (!runningProvider || runningProvider === freehand);
  const active = ready && !!scope && grant === scope;
  const live = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (grant && grant !== scope) {
      if (!fresh) grants.delete(draftKey);
      setGrant(undefined);
    }
    live.current = !error && ready ? scope : undefined;
    return () => {
      live.current = undefined;
    };
  }, [scope, ready, error, grant, draftKey, fresh]);

  function current() {
    return (
      active &&
      live.current === scope &&
      (fresh || grants.get(draftKey) === scope)
    );
  }
  function transfer(key: string) {
    if (!fresh || !scope || !current()) return;
    grants.set(key, scope);
    setGrant(undefined);
  }
  function control(
    device: string,
    disabled: boolean,
    reset: () => void,
  ): FreehandControl | undefined {
    if (!scope) return;
    return {
      scope,
      device,
      active,
      disabled,
      mounted,
      change(enabled) {
        if (disabled || live.current !== scope) return;
        if (!fresh) {
          if (enabled) grants.set(draftKey, scope);
          else grants.delete(draftKey);
        }
        setGrant(enabled ? scope : undefined);
        reset();
      },
    };
  }
  return { active, current, transfer, control };
}
