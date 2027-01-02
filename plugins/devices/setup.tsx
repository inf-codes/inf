import { Button } from "@inf.codes/ui/components/button";
import { Checkbox } from "@inf.codes/ui/components/checkbox";
import {
  ArrowRight,
  Check,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  Laptop,
  QrCode,
  Server,
  SquareTerminal,
  X,
} from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import type { Network } from "@inf.codes/ui-runtime";
import { useI18n } from "@inf.codes/ui-runtime";
import { useId, useRef, useState } from "react";
import { localAddress } from "./invitations";
import { Expiry } from "./phone";

export type Setup = "create" | "join" | "invite" | "phone";

const titles = {
  create: "Create network",
  join: "Join network",
  invite: "Add computer or server",
  phone: "Connect phone",
};
const actions = {
  create: "Create",
  join: "Join",
  invite: "Create invitation",
  phone: "Create QR code",
};

export function AddDevices({
  configured,
  busy,
  show,
  phone,
}: {
  configured: boolean;
  busy: boolean;
  show(mode: Setup): void;
  phone(): void;
}) {
  const { t: tr } = useI18n("ui");
  return (
    <section
      aria-label={tr("Add devices")}
      className="@container/devices space-y-3"
    >
      <div className="grid gap-3 @lg/devices:grid-cols-2">
        {[
          {
            title: titles.phone,
            description: "Scan a QR code to control your computers.",
            Icon: QrCode,
            action: phone,
          },
          {
            title: titles.invite,
            description: "Run agents on another machine using an invitation.",
            Icon: Server,
            action: () => show("invite"),
          },
        ].map(({ title, description, Icon, action }) => (
          <Button
            key={title}
            type="button"
            aria-label={title}
            variant="ghost"
            className="group/add grid h-auto min-w-0 grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-2 rounded-2xl border-border bg-card px-4 py-4 text-left whitespace-normal hover:border-foreground/25 hover:bg-muted @lg/devices:grid-cols-[1fr_auto]"
            disabled={busy}
            onClick={action}
          >
            <span className="grid size-10 place-items-center rounded-xl bg-foreground/5 @lg/devices:size-9">
              <Icon aria-hidden="true" className="size-[21px]" />
            </span>
            <span className="flex min-w-0 flex-col gap-1 @lg/devices:order-last @lg/devices:col-span-2">
              <span className="text-sm font-semibold">{title}</span>
              <span className="text-xs leading-4 font-normal text-pretty text-muted-foreground">
                {description}
              </span>
            </span>
            <ArrowRight
              aria-hidden="true"
              className="size-4 justify-self-end text-muted-foreground transition-transform group-hover/add:translate-x-0.5 motion-reduce:transition-none"
            />
          </Button>
        ))}
      </div>
      {!configured && (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <p className="text-xs text-muted-foreground">
            {tr("To use a custom relay, create a network first.")}
          </p>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            className="settings-action text-muted-foreground pointer-coarse:h-10"
            onClick={() => show("create")}
          >
            {tr("Create network")}
          </Button>
        </div>
      )}
    </section>
  );
}

export function SetupForm({
  network,
  mode,
  busy,
  back,
  submit,
}: {
  network: Network;
  mode: Setup;
  busy: boolean;
  back(): void;
  submit(input: {
    name: string;
    relay?: string;
    token: string;
    terminal: boolean;
    lanAddress?: string;
  }): void;
}) {
  const { t: tr } = useI18n("ui");
  const [name, setName] = useState("");
  const [relay, setRelay] = useState(network.relayUrl ?? "");
  const [token, setToken] = useState("");
  const [terminal, setTerminal] = useState(false);
  const [lanAddress, selectLan] = useState<string>();
  const joining = mode === "join";
  const creating = mode === "create";
  const phone = mode === "phone";
  const available = localAddress(network);
  const changed = !!lanAddress && lanAddress !== available;
  const lanHint = useId();
  const device = name.trim();
  const invalid = !!device && !/^[a-zA-Z0-9._-]{1,96}$/.test(device);
  const taken = network.configured
    ? network.deviceId === device ||
      network.peers.some((p) => p.deviceId === device)
    : mode === "invite" && device === "desktop";
  const help = useId();
  return (
    <form
      className="ui-card space-y-4 p-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (changed || busy) return;
        submit({
          name: device,
          relay: relay === network.relayUrl ? undefined : relay.trim(),
          token: token.trim(),
          terminal,
          lanAddress,
        });
      }}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1">
          <h3 className="ui-heading">{titles[mode]}</h3>
          <p className="ui-hint">
            {joining
              ? network.mobile
                ? tr(
                    "On the computer that manages the network, choose Devices → Connect phone → Use invitation code instead.",
                  )
                : tr(
                    "On the computer that manages the network, choose Devices → Add computer or server. Paste its one-time code here.",
                  )
              : creating
                ? tr(
                    "This computer will approve new devices. Other computers can join with an invitation.",
                  )
                : phone
                  ? tr(
                      "Create a one-time QR code to scan in Inf on your phone.",
                    )
                  : tr(
                      "Choose how you’ll enter the invitation on the new machine.",
                    )}
          </p>
        </div>
        {!network.mobile && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={tr("Cancel setup")}
            disabled={busy}
            onClick={back}
          >
            <X aria-hidden="true" />
          </Button>
        )}
      </div>
      {mode === "invite" && (
        <fieldset className="ui-segments" aria-label={tr("How to join")}>
          {[false, true].map((cli) => {
            const Icon = cli ? SquareTerminal : Laptop;
            return (
              <Button
                key={String(cli)}
                type="button"
                variant="ghost"
                aria-pressed={terminal === cli}
                className="ui-segment h-9 aria-pressed:bg-background aria-pressed:text-foreground"
                onClick={() => setTerminal(cli)}
              >
                <Icon aria-hidden="true" />
                {cli ? tr("Server CLI") : tr("Inf app")}
              </Button>
            );
          })}
        </fieldset>
      )}
      {joining && (
        <Label className="flex-col items-stretch">
          {tr("Invitation token")}
          <Input
            type="password"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            required
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder={tr("Paste invitation code")}
            className="pointer-coarse:h-11"
          />
        </Label>
      )}
      {!joining && !phone && (
        <div className="space-y-1.5">
          <Label className="flex-col items-stretch">
            {creating ? tr("Device name") : tr("New device name")}
            <Input
              required
              maxLength={96}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={
                creating ? "desktop" : terminal ? "build-server" : "laptop"
              }
              aria-invalid={invalid || taken}
              aria-describedby={help}
              className="pointer-coarse:h-11"
              autoCapitalize="none"
              autoComplete="off"
              spellCheck={false}
            />
          </Label>
          <p
            id={help}
            className={`text-xs ${taken || invalid ? "text-destructive" : "text-muted-foreground"}`}
          >
            {taken
              ? tr("This name is already in use. Choose another.")
              : tr("Use letters A–Z, numbers, dots, hyphens or underscores.")}
          </p>
        </div>
      )}
      {creating && (
        <Label className="flex-col items-stretch">
          {tr("Relay URL")}
          <Input
            type="url"
            required
            autoCapitalize="none"
            spellCheck={false}
            value={relay}
            onChange={(e) => setRelay(e.target.value)}
            className="pointer-coarse:h-11"
          />
        </Label>
      )}
      {(mode === "invite" || phone) && (available || lanAddress) && (
        <div className="space-y-1">
          <Label className="min-h-9">
            <Checkbox
              checked={!!lanAddress}
              disabled={busy}
              aria-label={tr("Use local network")}
              aria-describedby={lanHint}
              onCheckedChange={(checked) =>
                selectLan(checked ? available : undefined)
              }
            />
            {tr("Use local network")}
          </Label>
          <p id={lanHint} className="ui-hint">
            {tr(
              "The new device can connect only on the same network while this computer keeps the same IP address. Leave unchecked to use the usual relay.",
            )}
          </p>
          {changed && (
            <p className="text-sm text-destructive" role="alert">
              {tr(
                "The LAN address changed. Clear the selection and choose a connection again.",
              )}
            </p>
          )}
        </div>
      )}
      {mode === "invite" && (
        <p className="ui-hint text-xs">
          {!network.configured &&
            tr("This will create a private network on this computer.") + " "}
          {terminal
            ? tr(
                "Start Core on the server first. You’ll have two minutes to enter the code in its terminal.",
              )
            : tr(
                "Open Inf on the other computer first. You’ll have two minutes to enter the code.",
              )}
        </p>
      )}
      <Button
        type="submit"
        className="settings-action pointer-coarse:h-11"
        disabled={
          busy ||
          changed ||
          (joining
            ? !token.trim()
            : !phone &&
              (!device || invalid || taken || (creating && !relay.trim())))
        }
      >
        {actions[mode]}
        <ArrowRight aria-hidden="true" />
      </Button>
    </form>
  );
}

export function InvitationCode({
  token,
  clear,
  busy,
}: {
  token: string;
  clear(): void;
  busy: boolean;
}) {
  const { t: tr } = useI18n("ui");
  const [copied, setCopied] = useState(false);
  const [reveal, setReveal] = useState(false);
  const [manual, setManual] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  return (
    <div className="space-y-3">
      <div className="relative">
        <Input
          className="h-10 pr-11 font-mono text-xs md:text-xs"
          type={reveal ? "text" : "password"}
          autoComplete="off"
          spellCheck={false}
          aria-label={tr("Invitation token")}
          readOnly
          ref={field}
          value={token}
          onFocus={(event) => event.currentTarget.select()}
        />
        <Button
          type="button"
          className="absolute top-1/2 right-1 -translate-y-1/2"
          variant="ghost"
          size="icon"
          aria-label={
            reveal ? tr("Hide invitation code") : tr("Show invitation code")
          }
          onClick={() => setReveal(!reveal)}
        >
          {reveal ? <EyeOff /> : <Eye />}
        </Button>
      </div>
      {manual && (
        <p role="status" className="ui-hint">
          {tr("Copy the selected code manually.")}
        </p>
      )}
      <div className="settings-actions flex flex-wrap items-center gap-2">
        <Button
          type="button"
          className="pointer-coarse:h-10"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(token);
              setManual(false);
              setCopied(true);
            } catch {
              setCopied(false);
              setManual(true);
              setReveal(true);
              requestAnimationFrame(() => {
                field.current?.focus();
                field.current?.select();
              });
            }
          }}
        >
          {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          {copied ? tr("Copied") : tr("Copy code")}
        </Button>
        <Button
          variant="ghost"
          type="button"
          className="pointer-coarse:h-10"
          disabled={busy}
          onClick={clear}
        >
          {tr("Cancel invitation")}
        </Button>
      </div>
    </div>
  );
}

export function ComputerInvite({
  invitation,
  busy,
  clear,
}: {
  invitation: {
    token: string;
    deviceId: string;
    expiresAt: number;
    terminal?: boolean;
    lanAddress?: string;
  };
  busy: boolean;
  clear(): void;
}) {
  const { t: tr } = useI18n("ui");
  const [terminal, setTerminal] = useState(invitation.terminal);
  return (
    <section className="ui-card space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="ui-heading min-w-0 wrap-anywhere">
          {tr("Connect")} {invitation.deviceId}
        </h3>
        <Expiry expiresAt={invitation.expiresAt} />
      </div>
      <div className="space-y-2">
        {invitation.lanAddress && (
          <p className="ui-hint">
            {tr("Local network only. Keep both computers on the same network.")}
          </p>
        )}
        {terminal ? (
          <>
            <p className="ui-hint">
              {tr(
                "On the server, start Core and set INF_PROFILE to its profile directory. Run this from the Inf repository.",
              )}
            </p>
            <pre className="flex items-center gap-2 rounded-lg bg-background p-3 text-xs wrap-anywhere whitespace-pre-wrap select-text">
              <SquareTerminal className="size-4 shrink-0" aria-hidden="true" />
              bun apps/cli/index.ts devices join
            </pre>
            <p className="ui-hint">
              {tr("Paste this one-time code at the prompt and press Enter.")}
            </p>
          </>
        ) : (
          <p className="ui-hint">
            {tr("On the other computer, open")}{" "}
            <strong className="font-medium text-foreground">
              {tr("Inf → Devices → Join network")}
            </strong>
            {tr(". Paste this one-time code and click Join.")}
          </p>
        )}
        <InvitationCode token={invitation.token} clear={clear} busy={busy} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-1 border-t border-border pt-3">
        <p className="text-xs text-muted-foreground" role="status">
          {tr("Waiting for the other device. Keep this page open.")}
        </p>
        <Button
          type="button"
          variant="link"
          size="sm"
          onClick={() => setTerminal(!terminal)}
        >
          {terminal ? tr("Use the Inf app") : tr("Use server CLI")}
        </Button>
      </div>
    </section>
  );
}

export function NetworkDetails({ network }: { network: Network }) {
  const { t: tr } = useI18n("ui");
  return (
    <details className="group text-xs text-muted-foreground">
      <summary className="flex min-h-9 cursor-pointer list-none items-center gap-1.5 hover:text-foreground [&::-webkit-details-marker]:hidden">
        <ChevronRight
          className="size-4 transition-transform group-open:rotate-90"
          aria-hidden="true"
        />
        {tr("Network details")}
      </summary>
      <dl className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 gap-y-2 rounded-xl bg-muted/50 p-4">
        <dt>{tr("Relay URL")}</dt>
        <dd className="font-mono break-all select-text">{network.relayUrl}</dd>
        <dt>{tr("Network ID")}</dt>
        <dd className="font-mono break-all select-text">{network.networkId}</dd>
      </dl>
    </details>
  );
}
