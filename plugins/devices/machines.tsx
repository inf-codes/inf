import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@inf.codes/ui/components/dropdown-menu";
import {
  Ban,
  Check,
  Ellipsis,
  Gauge,
  Monitor,
  Pencil,
  Server,
  Smartphone,
} from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import { StatusDot } from "@inf.codes/ui/components/status-dot";
import {
  errorMessage,
  type Network,
  useCore,
  useI18n,
} from "@inf.codes/ui-runtime";
import { useState } from "react";
import { useDeviceNames } from "../../packages/ui-runtime/src/device-names";

interface Actions {
  busy: boolean;
  onRevoke?: (id: string) => void;
  onRename?: (id: string, name: string) => Promise<void>;
}

// Keep the sizing on a native element so it also works in older WebViews
// where the shared StatusDot doesn't forward the view's CSS scope.
export function Presence({ online }: { online: boolean }) {
  return (
    <span
      data-presence=""
      aria-hidden="true"
      className={`grid size-2 shrink-0 place-items-center [&_svg]:size-2 ${online ? "text-[#249666] dark:text-[#51c995]" : "text-muted-foreground"}`}
    >
      <StatusDot active={online} />
    </span>
  );
}

function Rename({
  id,
  label,
  close,
  save,
}: {
  id: string;
  label: string;
  close(): void;
  save: NonNullable<Actions["onRename"]>;
}) {
  const { t: tr } = useI18n("ui");
  const [name, setName] = useState(label);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = name.trim();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{tr("Rename device")}</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {tr(
              "Everyone on this network will see the new name. The device ID stays",
            )}{" "}
            <code>{id}</code>.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!input || busy) return;
            setBusy(true);
            try {
              await save(id, input === id ? "" : input);
              close();
            } catch (reason) {
              setError(errorMessage(reason));
              setBusy(false);
            }
          }}
        >
          <Label className="flex-col items-stretch">
            {tr("Display name")}
            <Input
              required
              autoComplete="off"
              className="pointer-coarse:h-11"
              value={name}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => {
                setName(e.target.value);
                setError("");
              }}
            />
          </Label>
          {error && (
            <p role="alert" className="text-sm wrap-anywhere">
              {error}
            </p>
          )}
          <DialogFooter>
            {id !== label && (
              <Button
                type="button"
                className="mr-auto"
                variant="ghost"
                onClick={() => setName(id)}
              >
                {tr("Use ID")}
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              onClick={close}
              disabled={busy}
            >
              {tr("Cancel")}
            </Button>
            <Button
              type="submit"
              disabled={
                !input ||
                input === label ||
                Array.from(input).length > 48 ||
                busy
              }
            >
              {tr("Save name")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function DeviceRow({
  id,
  online,
  active,
  onSelect,
  busy,
  onRevoke,
  onRename,
  self,
}: Actions & {
  id: string;
  self?: boolean;
  online?: boolean;
  active?: boolean;
  onSelect?(id: string | null): void;
}) {
  const { t: tr } = useI18n("ui");
  const { local } = useCore();
  const label = useDeviceNames().get(id) ?? id;
  const [result, display] = useState("");
  const [checking, setChecking] = useState(false);
  const [editing, setEditing] = useState(false);
  async function check() {
    setChecking(true);
    display("");
    const start = performance.now();
    try {
      const identity = await local<{ deviceId: string }>(
        self ? "network.ping" : "network.call",
        self ? {} : { peer: id, method: "network.ping", params: {} },
      );
      if (!identity.deviceId || (!self && identity.deviceId !== id))
        throw Error("Identity mismatch");
      display(`${Math.round(performance.now() - start)} ms`);
    } catch {
      display("No response");
    } finally {
      setChecking(false);
    }
  }
  const Icon = !onSelect ? Smartphone : self ? Monitor : Server;
  const description = tr(
    self
      ? "This computer"
      : onSelect
        ? "Remote computer"
        : online === undefined
          ? "Controls computers on this network"
          : "Remote access",
  );
  const canCheck = !!onSelect && !!online;
  const contents = (
    <>
      <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-foreground/5 text-foreground">
        <Icon className="size-5" aria-hidden="true" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
        <span className="flex w-full items-center gap-1.5 font-medium">
          <span dir="auto" className="min-w-0 truncate" title={label}>
            {label}
          </span>
          {active && (
            <>
              <Check aria-hidden="true" className="size-3.5 shrink-0" />
              <span className="sr-only">{tr("Selected")}</span>
            </>
          )}
        </span>
        {label !== description && (
          <span className="w-full truncate text-left text-xs text-muted-foreground">
            {label !== id ? id : description}
          </span>
        )}
      </span>
      {online !== undefined && (
        <span className="flex shrink-0 flex-col items-end gap-0.5 text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <Presence online={online} />
            {online ? tr("Online") : tr("Offline")}
          </span>
          {online && (
            <span role="status" className="tabular-nums empty:hidden">
              {checking ? tr("Checking…") : result}
            </span>
          )}
        </span>
      )}
    </>
  );
  return (
    <li className="flex min-w-0 items-center gap-2 py-2.5">
      {onSelect ? (
        <button
          type="button"
          disabled={busy || active || !online}
          aria-current={active ? "true" : undefined}
          aria-label={
            self ? tr("Use this computer") : tr("Use {label}", { label })
          }
          className="-mx-1.5 flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-lg px-1.5 text-left outline-offset-2 enabled:cursor-pointer enabled:hover:bg-muted"
          onClick={() => onSelect(self ? null : id)}
        >
          {contents}
        </button>
      ) : (
        <div className="flex min-h-11 min-w-0 flex-1 items-center gap-3">
          {contents}
        </div>
      )}
      {onSelect && !canCheck && !onRename && !onRevoke && (
        <span
          aria-hidden="true"
          className="size-8 shrink-0 pointer-coarse:size-10"
        />
      )}
      {(canCheck || onRename || onRevoke) && (
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label={tr("Manage {label}", { label })}
            disabled={busy}
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-8 text-muted-foreground pointer-coarse:size-10"
              />
            }
          >
            <Ellipsis />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-44">
            {onRename && (
              <DropdownMenuItem onClick={() => setEditing(true)}>
                <Pencil />
                {tr("Rename")}
              </DropdownMenuItem>
            )}
            {canCheck && (
              <DropdownMenuItem disabled={checking} onClick={check}>
                <Gauge />
                {tr("Check connection")}
              </DropdownMenuItem>
            )}
            {onRevoke && (
              <>
                {(canCheck || onRename) && <DropdownMenuSeparator />}
                <DropdownMenuItem onClick={() => onRevoke(id)}>
                  <Ban />
                  {tr("Revoke access")}
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {editing && onRename && (
        <Rename
          id={id}
          label={label}
          save={onRename}
          close={() => setEditing(false)}
        />
      )}
    </li>
  );
}

export function Machines({
  network,
  onSelect,
  ...actions
}: Actions & { network: Network; onSelect(id: string | null): void }) {
  const { t: tr } = useI18n("ui");
  const { selected } = useCore();
  const nodes = network.peers
    .filter((peer) => peer.role === "node")
    .sort(
      (a, b) =>
        Number(b.online) - Number(a.online) ||
        a.deviceId.localeCompare(b.deviceId),
    );
  return (
    <section className="space-y-3">
      <h3 className="ui-heading">{tr("Computers and servers")}</h3>
      {nodes.length > 0 && (
        <p className="ui-hint -mt-2">
          {tr("Select a computer to open its projects and chats.")}
        </p>
      )}
      <ul className="ui-group" aria-label={tr("Computers")}>
        {!network.mobile && (
          <DeviceRow
            self
            id={network.configured ? network.deviceId : tr("This computer")}
            online
            active={!selected}
            busy={actions.busy}
            onRename={actions.onRename}
            onSelect={onSelect}
          />
        )}
        {nodes.map((peer) => (
          <DeviceRow
            key={peer.deviceId}
            id={peer.deviceId}
            online={peer.online}
            active={peer.deviceId === selected}
            onSelect={onSelect}
            {...actions}
          />
        ))}
      </ul>
      {network.mobile && nodes.length === 0 && (
        <p className="ui-hint">
          {tr(
            "No computers available. Open Inf on a paired computer or scan a new QR code.",
          )}
        </p>
      )}
    </section>
  );
}

export function PhoneList({
  phones,
  ...actions
}: Actions & { phones: { deviceId: string; online?: boolean }[] }) {
  const { t: tr } = useI18n("ui");
  const self = phones[0]?.online === undefined;
  return (
    <section className="space-y-3">
      <h3 className="ui-heading">{self ? tr("This phone") : tr("Phones")}</h3>
      <ul className="ui-group">
        {phones.map(({ deviceId, online }) => (
          <DeviceRow
            key={deviceId}
            id={deviceId}
            online={online}
            {...actions}
          />
        ))}
      </ul>
    </section>
  );
}
