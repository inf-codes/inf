import { Badge } from "@inf.codes/ui/components/badge";
import { Button } from "@inf.codes/ui/components/button";
import { Monitor, Server, Smartphone } from "@inf.codes/ui/components/icons";
import { StatusDot } from "@inf.codes/ui/components/status-dot";
import { type Network, useCore } from "@inf.codes/ui-runtime";
import { useState } from "react";

function CheckConnection({
  peer,
  online,
}: {
  peer: string | null;
  online: boolean;
}) {
  const { local } = useCore();
  const [result, display] = useState("");
  const [busy, setBusy] = useState(false);
  async function check() {
    setBusy(true);
    display("");
    const start = performance.now();
    try {
      const identity = await local<{ deviceId: string }>(
        peer === null ? "network.ping" : "network.call",
        peer === null ? {} : { peer, method: "network.ping", params: {} },
      );
      if (!identity.deviceId || (peer && identity.deviceId !== peer))
        throw Error("Identity mismatch");
      display(`Latency ${Math.round(performance.now() - start)} ms`);
    } catch {
      display("No response from this computer.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button
        className="min-h-10 sm:min-h-8"
        variant="outline"
        disabled={busy || !online}
        onClick={check}
      >
        {busy ? "Waiting…" : "Check connection"}
      </Button>
      <span
        role="status"
        className="order-last basis-full text-xs text-muted-foreground empty:hidden"
      >
        {result}
      </span>
    </>
  );
}

interface Actions {
  busy: boolean;
  onRevoke?: (id: string) => void;
}

function Revoke({ deviceId, busy, onRevoke }: Actions & { deviceId: string }) {
  if (!onRevoke) return null;
  return (
    <Button
      type="button"
      variant="outline"
      className="min-h-10 sm:min-h-8"
      aria-label={`Revoke ${deviceId}`}
      disabled={busy}
      onClick={() => onRevoke(deviceId)}
    >
      Revoke access
    </Button>
  );
}

function Machine({
  id,
  label,
  online,
  active,
  onSelect,
  ...actions
}: Actions & {
  id: string | null;
  label: string;
  online: boolean;
  active: boolean;
  onSelect(id: string | null): void;
}) {
  const Icon = id === null ? Monitor : Server;
  return (
    <li className="flex flex-col gap-3 py-4">
      <button
        type="button"
        disabled={actions.busy || active || !online}
        aria-current={active ? "true" : undefined}
        aria-label={id === null ? "Use this computer" : `Use ${id}`}
        className="flex items-center gap-3 rounded-lg text-left outline-offset-4 enabled:cursor-pointer enabled:hover:underline"
        onClick={() => onSelect(id)}
      >
        <Icon
          className="size-[18px] shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium wrap-anywhere" dir="auto">
            {label}
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {[
              id === null && label !== "This computer" ? "This computer" : null,
              active ? "Selected" : online ? "Open projects and chats" : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </span>
        <Badge variant={online ? "secondary" : "outline"}>
          <StatusDot
            active={online}
            className={
              online ? "text-[var(--online)]" : "text-muted-foreground"
            }
          />
          {online ? "Online" : "Offline"}
        </Badge>
      </button>
      <div className="flex flex-wrap gap-2 sm:pl-7">
        <CheckConnection peer={id} online={online} key={String(online)} />
        {id && <Revoke deviceId={id} {...actions} />}
      </div>
    </li>
  );
}

export function Machines({
  network,
  onSelect,
  ...actions
}: Actions & { network: Network; onSelect(id: string | null): void }) {
  const { selected } = useCore();
  const nodes = network.peers
    .filter((peer) => peer.role === "node")
    .sort(
      (a, b) =>
        Number(b.online) - Number(a.online) ||
        a.deviceId.localeCompare(b.deviceId),
    );
  return (
    <ul className="ui-group" aria-label="Computers">
      {!network.mobile && (
        <Machine
          id={null}
          label={network.configured ? network.deviceId : "This computer"}
          online
          active={!selected}
          busy={actions.busy}
          onSelect={onSelect}
        />
      )}
      {nodes.map((peer) => (
        <Machine
          key={peer.deviceId}
          id={peer.deviceId}
          label={peer.deviceId}
          online={peer.online}
          active={peer.deviceId === selected}
          onSelect={onSelect}
          {...actions}
        />
      ))}
    </ul>
  );
}

export function PhoneList({
  phones,
  ...actions
}: Actions & { phones: { deviceId: string; online?: boolean }[] }) {
  return (
    <ul className="ui-group">
      {phones.map(({ deviceId, online }) => (
        <li key={deviceId} className="space-y-3 py-3">
          <div className="flex items-center gap-3">
            <Smartphone
              className="size-[18px] shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium wrap-anywhere" dir="auto">
                {deviceId}
              </p>
              {online !== undefined && (
                <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <StatusDot active={online} />
                  {online ? "Online" : "Offline"}
                </p>
              )}
            </div>
          </div>
          {actions.onRevoke && (
            <div className="sm:pl-7">
              <Revoke deviceId={deviceId} {...actions} />
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}
