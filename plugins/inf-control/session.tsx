import { Button } from "@inf.codes/ui/components/button";
import { useSettingsRefresh } from "@inf.codes/ui/hooks/use-settings-refresh";
import { errorMessage, useCore } from "@inf.codes/ui-runtime";
import { useCallback, useRef, useState } from "react";
import { backend, type Overview } from "./model";

export function useTarget() {
  const { state, error, selected } = useCore();
  const enabled = state?.plugins.some(
    (item) => item.id === backend && item.enabled !== false,
  );
  return {
    enabled: !!enabled,
    online: !!enabled && !error,
    node: state?.identity.nodeId,
    device: selected ?? "This computer",
    deviceId: state?.identity.deviceId,
  };
}

export function useOverview(visible: boolean) {
  const { node, online } = useTarget();
  const { state, query, plugin } = useCore();
  const [snapshot, receive] = useState<{
    node: string;
    data?: Overview;
    error?: string;
  }>();
  const [busy, setBusy] = useState(false);
  const [failure, fail] = useState("");
  const saving = useRef(false);
  const live = visible && online;
  const read = useCallback(
    () =>
      query<Overview>("plugin.call", {
        plugin: backend,
        method: "overview",
        params: {},
      }),
    [query, node],
  );
  const refresh = useSettingsRefresh({
    enabled: live && !!node,
    cursor: state?.cursor,
    read,
    onData(data) {
      if (node) receive({ node, data });
    },
    onError(error) {
      if (node) receive({ node, error: errorMessage(error) });
    },
  });
  async function submit(
    method: "configure" | "stop" | "decide" | "request",
    params: Record<string, unknown>,
    done?: () => void,
  ) {
    if (!live || saving.current) return;
    saving.current = true;
    setBusy(true);
    fail("");
    try {
      await plugin(backend, method, params);
      done?.();
    } catch (error) {
      fail(errorMessage(error));
    } finally {
      saving.current = false;
      setBusy(false);
      refresh();
    }
  }
  const current = snapshot?.node === node && live ? snapshot : undefined;
  return {
    data: current?.data,
    loadError: current?.error,
    failure,
    busy,
    submit,
    refresh,
    dismiss: () => fail(""),
  };
}
export type Session = ReturnType<typeof useOverview>;
export function Notice({ session }: { session: Session }) {
  if (session.loadError)
    return (
      <div className="flex items-center justify-between gap-2">
        <p role="alert" className="ui-hint wrap-anywhere">
          {session.loadError}
        </p>
        <Button variant="outline" onClick={session.refresh}>
          Try again
        </Button>
      </div>
    );
  if (session.failure)
    return (
      <p role="alert" className="text-sm text-destructive wrap-anywhere">
        {session.failure}
      </p>
    );
  return null;
}
