import { Button } from "@inf.codes/ui/components/button";
import { useSettingsRefresh } from "@inf.codes/ui/hooks/use-settings-refresh";
import { errorMessage, useCore, useI18n } from "@inf.codes/ui-runtime";
import { useCallback, useState } from "react";
import { backend, type Overview } from "./model";

export {
  active,
  type Delivery,
  deliveryLabel,
  type NamedChat,
  namedChats,
  type Status,
} from "./model";

export type ControlActions = { taskId?: string; close?: () => void };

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
  const { state, query } = useCore();
  const [snapshot, receive] = useState<{
    node: string;
    data?: Overview;
    error?: string;
  }>();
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
  // Use a confirmed limit immediately. A second edit may arrive before the
  // next overview, and a late receipt must never switch computers or undo
  // a newer policy. Proposals and deliveries refresh independently.
  function confirmPolicy({ limit, autoArchive, revision }: Overview) {
    receive((current) =>
      current?.data && current.node === node && current.data.revision < revision
        ? {
            node: current.node,
            data: { ...current.data, limit, autoArchive, revision },
          }
        : current,
    );
  }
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
  const current = snapshot?.node === node && live ? snapshot : undefined;
  return {
    data: current?.data,
    loadError: current?.error,
    live,
    refresh,
    confirmPolicy,
  };
}

export function Notice({
  session,
}: {
  session: ReturnType<typeof useOverview> & { failure?: string };
}) {
  const { t: tr } = useI18n("ui");
  if (session.loadError)
    return (
      <div className="flex items-center justify-between gap-2">
        <p role="alert" className="ui-hint wrap-anywhere">
          {session.loadError}
        </p>
        <Button variant="outline" onClick={session.refresh}>
          {tr("Try again")}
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
