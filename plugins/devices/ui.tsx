import devices from "@iconify-icons/ph/devices";
import { Button } from "@inf.codes/ui/components/button";
import { Checkbox } from "@inf.codes/ui/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import {
  CircleCheck,
  MonitorSmartphone,
  Plus,
  QrCode,
} from "@inf.codes/ui/components/icons";
import { Label } from "@inf.codes/ui/components/label";
import { Mascot } from "@inf.codes/ui/components/mascot";
import {
  defineView,
  errorMessage,
  type Network,
  type PageProps,
  useArea,
  useCore,
  useI18n,
} from "@inf.codes/ui-runtime";
import { useEffect, useRef, useState } from "react";

import { pairingEmoji } from "../../packages/transport/pairing";
import { useDeviceNames } from "../../packages/ui-runtime/src/device-names";
import { invitationParams, localAddress } from "./invitations";
import { Machines, PhoneList, Presence } from "./machines";
import { ownerNames, useNameSync } from "./names";
import { PhonePairing } from "./phone";
import { JoinNetwork } from "./profiles";
import {
  AddDevices,
  ComputerInvite,
  InvitationCode,
  NetworkDetails,
  type Setup,
  SetupForm,
} from "./setup";

type Peer = Network["peers"][number];
interface Invite {
  id: string;
  deviceId: string;
  role: Peer["role"];
  token: string;
  qrToken: string;
  terminal?: boolean;
  lanAddress?: string;
  expiresAt: number;
}
type Request = Omit<Invite, "token" | "qrToken"> & { fingerprint: string };

function Fingerprint({ value }: { value: string }) {
  const { t: tr } = useI18n("ui");
  const emoji = pairingEmoji(value);
  const full = (
    <code className="block wrap-anywhere font-mono text-sm">{value}</code>
  );
  if (!emoji) return full;
  return (
    <>
      <p
        dir="ltr"
        data-pairing-emoji=""
        className="rounded-xl bg-muted py-3 text-center text-[clamp(20px,4vw,30px)] leading-normal"
      >
        {emoji}
      </p>
      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer">{tr("Full fingerprint")}</summary>
        {full}
      </details>
    </>
  );
}

function Approval({
  item,
  busy,
  approve,
  cancel,
}: {
  item: Request;
  busy: boolean;
  approve(): void;
  cancel(): void;
}) {
  const { t: tr } = useI18n("ui");
  const [verified, verify] = useState(false);
  return (
    <section className="ui-card space-y-3 p-4">
      <h3 className="ui-heading wrap-anywhere">
        {tr("Connect")} {item.deviceId}?
      </h3>
      <p className="text-xs text-muted-foreground">
        {tr("Compare all seven emoji in order on both devices.")}{" "}
        {item.role === "node"
          ? tr(
              "This computer can run agents and access other computers in your network.",
            )
          : tr("This phone can control computers on your network.")}
      </p>
      <Fingerprint value={item.fingerprint} />
      <Label className="flex items-center gap-2">
        <Checkbox
          checked={verified}
          onCheckedChange={verify}
          aria-label={tr("The emoji match")}
        />
        {tr("The emoji match")}
      </Label>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" disabled={busy || !verified} onClick={approve}>
          {tr("Approve pairing")}
        </Button>
        <Button
          variant="ghost"
          type="button"
          className="text-danger"
          disabled={busy}
          onClick={cancel}
        >
          {tr("Reject")}
        </Button>
      </div>
    </section>
  );
}

const settingsPage = "inf.settings/settings";
const settingsArea = "settings.pages/v1";

function PhoneConnection() {
  const { t: tr } = useI18n("ui");
  const { state } = useCore();
  const connecting = !state && "ReactNativeWebView" in window;
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!connecting) return;
    const timer = setTimeout(() => setSlow(true), 4000);
    return () => clearTimeout(timer);
  }, [connecting]);
  if (!connecting) return null;
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 overflow-auto px-6 text-center">
      <div className="w-14 shrink-0 text-foreground">
        <Mascot />
      </div>
      <p role="status" className="text-sm text-muted-foreground">
        {tr("Connecting to your computer…")}
      </p>
      {slow && (
        <Button
          variant="outline"
          className="min-h-11"
          onClick={() => window.dispatchEvent(new Event("inf:devices"))}
        >
          {tr("Open Devices")}
        </Button>
      )}
    </div>
  );
}

function Devices({
  page,
  closeDrawer,
  inline = false,
}: {
  page: string;
  inline?: boolean;
  closeDrawer(): void;
}) {
  const { t: tr } = useI18n("ui");
  const { local, state, selected, selectNode, error } = useCore();
  const screens = useArea("workbench.pages/v1");
  const settings = useArea(settingsArea);
  const showing =
    screens.activeId === settingsPage && settings.activeId === page;
  const [dialogOpen, setOpen] = useState(false);
  const open = inline || dialogOpen;
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [failure, setFailure] = useState("");
  const [refresh, update] = useState(0);
  const [network, setNetwork] = useState<Network>();
  const names = useDeviceNames();
  useNameSync(inline ? undefined : network);
  const [pending, setPending] = useState<Request[]>([]);
  const [revoke, setRevoke] = useState<string>();
  const [mode, setMode] = useState<Setup>();
  const [success, setSuccess] = useState("");
  const [fingerprint, setFingerprint] = useState("");
  const [invitation, setInvitation] = useState<Invite>();
  const phone = invitation?.role === "client" ? invitation : undefined;
  const session = useRef(0);
  const activeInvite = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!open) {
      setInvitation(undefined);
      return;
    }
    return () => {
      session.current++;
      const id = activeInvite.current;
      activeInvite.current = undefined;
      if (id) void local("network.cancel", { id }).catch(() => {});
    };
  }, [open, local]);
  const active = network?.peers.find((peer) => peer.deviceId === selected);
  const offline = !!error || active?.online === false;
  const name =
    names.get(selected ?? network?.deviceId ?? "") ??
    selected ??
    tr(network?.mobile ? "Choose a computer" : "This computer");
  const prompted = useRef(false);
  const openedJoin = useRef(false);
  useEffect(() => {
    if (!network?.joinOnOpen || network.configured || openedJoin.current)
      return;
    openedJoin.current = true;
    setMode("join");
    if (!open) show();
  });
  useEffect(() => {
    if (inline) return;
    function shortcut(event: KeyboardEvent) {
      if (
        (event.metaKey || event.ctrlKey) &&
        event.shiftKey &&
        !event.altKey &&
        !event.isComposing &&
        !event.defaultPrevented &&
        event.code === "KeyD" &&
        !document.querySelector('[role="dialog"], [role="menu"]')
      ) {
        event.preventDefault();
        show();
      }
    }
    window.addEventListener("keydown", shortcut);
    window.addEventListener("inf:devices", show);
    return () => {
      window.removeEventListener("keydown", shortcut);
      window.removeEventListener("inf:devices", show);
    };
  });
  function show() {
    closeDrawer();
    // Devices is required even if the user disabled the settings plugin.
    if (screens.canOpen(settingsPage) && settings.canOpen(page)) {
      settings.open(page);
      screens.open(settingsPage);
    } else setOpen(true);
  }
  useEffect(() => {
    if (inline) return;
    // A paired phone can have no selected node until the first snapshot
    // arrives. Only a genuinely unpaired phone needs the setup dialog.
    if (
      network?.mobile &&
      network.configured === false &&
      !selected &&
      !prompted.current
    ) {
      prompted.current = true;
      // A second modal sheet would make the pairing dialog inert.
      closeDrawer();
      setOpen(true);
    } else if (
      network?.mobile &&
      (network.configured || selected) &&
      prompted.current
    ) {
      prompted.current = false;
      setOpen(false);
      closeDrawer();
    }
  }, [network?.mobile, network?.configured, selected, closeDrawer, inline]);
  useEffect(() => {
    if (!open) {
      setNotice("");
      setRevoke(undefined);
      setMode(undefined);
      setSuccess("");
    }
  }, [open]);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const next = await local<Network>("network.list", {});
        if (stopped) return;
        if (!Array.isArray(next?.peers))
          throw Error("Device management unavailable");
        setNetwork(next);
        if (next.configured || next.pairingError) {
          setFingerprint("");
          if (next.configured)
            setMode((previous) => (previous === "join" ? undefined : previous));
        }
        if (open && next.owner) {
          const requests = await local<Request[]>("network.pending", {});
          if (!stopped) setPending(requests);
        }
        if (!stopped) setFailure("");
      } catch (reason) {
        if (!stopped) setFailure(errorMessage(reason));
      } finally {
        if (!stopped) timer = setTimeout(read, open ? 1200 : 5000);
      }
    }
    void read();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [open, local, refresh]);

  useEffect(() => {
    if (!invitation) return;
    if (
      invitation.lanAddress &&
      invitation.lanAddress !== network?.lanAddress
    ) {
      activeInvite.current = undefined;
      setInvitation(undefined);
      setPending((items) => items.filter((item) => item.id !== invitation.id));
      // The address can change while an invitation is being issued. Cancel
      // it even if the old listener has already discarded its invitations.
      void local("network.cancel", { id: invitation.id }).catch(() => {});
      setNotice("The LAN address changed. Create a new invitation.");
      return;
    }
    const timeout = setTimeout(
      () => {
        activeInvite.current = undefined;
        setInvitation(undefined);
        setNotice("Invitation expired. Create a new invitation to try again.");
      },
      Math.max(0, invitation.expiresAt * 1000 - Date.now()),
    );
    return () => clearTimeout(timeout);
  }, [invitation, network?.lanAddress, local]);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setNotice("");
    setSuccess("");
    try {
      await action();
    } catch (reason) {
      setNotice(errorMessage(reason));
    } finally {
      setBusy(false);
      update((n) => n + 1);
    }
  }

  async function createNetwork(name = "desktop", relay?: string) {
    const created = await local<Network>("network.create", {
      deviceId: name,
      ...(relay === undefined ? {} : { relayUrl: relay }),
    });
    setNetwork(created);
    return created;
  }

  async function invite(
    role: Peer["role"],
    {
      name,
      terminal,
      lanAddress,
    }: { name?: string; terminal?: boolean; lanAddress?: string } = {},
  ) {
    if (!network) return;
    const current = session.current;
    const owner = network.configured ? network : await createNetwork();
    if (session.current !== current) return;
    let deviceId = name;
    if (!deviceId) {
      const taken = new Set([
        owner.deviceId,
        ...owner.peers.map((p) => p.deviceId),
        ...pending.map((p) => p.deviceId),
      ]);
      deviceId = "phone";
      for (let i = 2; taken.has(deviceId); i++) deviceId = `phone-${i}`;
    }
    const next = await local<Invite>(
      "network.invite",
      invitationParams(owner, deviceId, role, lanAddress),
    );
    if (current !== session.current) {
      await local("network.cancel", { id: next.id });
      return;
    }
    activeInvite.current = next.id;
    setInvitation({ ...next, terminal, lanAddress });
    setMode(undefined);
  }

  function setup(next?: Setup) {
    setNotice("");
    setSuccess("");
    setMode(next);
  }

  function switchTo(peer: string | null) {
    return run(async () => {
      await selectNode(peer);
      if (inline) screens.clear();
      setOpen(false);
      closeDrawer();
    });
  }

  function resolvePairing(id: string, approved?: string) {
    return run(async () => {
      if (approved) {
        const name = pending.find((item) => item.id === id)?.deviceId;
        await local("network.approve", { id, fingerprint: approved });
        setSuccess(name ? `Access granted to ${name}.` : "Pairing approved.");
      } else await local("network.cancel", { id });
      if (invitation?.id === id) {
        activeInvite.current = undefined;
        setInvitation(undefined);
      }
      setPending((all) => all.filter((item) => item.id !== id));
    });
  }

  function approval(request: Request) {
    return (
      <Approval
        key={request.id + request.fingerprint}
        item={request}
        busy={busy}
        approve={() => resolvePairing(request.id, request.fingerprint)}
        cancel={() => resolvePairing(request.id)}
      />
    );
  }
  const phoneRequest = pending.find((item) => item.id === phone?.id);
  const phones = network?.peers.filter((peer) => peer.role === "client") ?? [];
  const onRevoke = network?.owner ? setRevoke : undefined;
  const onRename = network?.owner
    ? async (deviceId: string, name: string) => {
        const updated = await local<Network>("network.rename", {
          deviceId,
          name,
        });
        ownerNames(updated);
        setNetwork(updated);
        update((n) => n + 1);
      }
    : undefined;
  const canInvite =
    network && !network.mobile && (network.owner || !network.configured);
  const setupMode = network?.mobile && !network.configured ? "join" : mode;
  const connected = network?.peers.some((p) => p.role === "node" && p.online);
  const problem = notice || failure || network?.pairingError;
  const content = (
    <>
      {!network && !failure && (
        <p className="ui-hint" role="status">
          {tr("Loading devices…")}
        </p>
      )}
      {network && (
        <>
          {!network.mobile &&
            (network.configured ? (
              <div
                className={`flex flex-wrap items-center gap-x-3 gap-y-1 text-[length:var(--text-ui)] ${inline ? "md:-mt-3" : ""}`}
              >
                <span className="flex items-center gap-1.5 font-medium">
                  <Presence online={!!network.relayConnected} />
                  {network.relayConnected
                    ? tr("Relay connected")
                    : tr("Connecting to relay…")}
                </span>
                <span className="text-muted-foreground">
                  {network.owner
                    ? tr("You manage access from this computer.")
                    : tr("Only the network owner can add devices.")}
                </span>
                <JoinNetwork />
              </div>
            ) : (
              !fingerprint &&
              !setupMode && (
                <div
                  className={`flex flex-wrap items-center gap-2 ${inline ? "md:-mt-3" : ""}`}
                >
                  <p className="ui-hint">
                    {tr("Add your first device or join with an invitation.")}
                  </p>
                  <Button
                    type="button"
                    className="settings-action ml-auto pointer-coarse:h-10"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => setup("join")}
                  >
                    <Plus aria-hidden="true" /> {tr("Join network")}
                  </Button>
                </div>
              )
            ))}
          {network.owner &&
            pending.filter((item) => item.id !== phone?.id).map(approval)}
          {success && (
            <p
              role="status"
              className="flex items-center gap-2 text-sm wrap-anywhere"
            >
              <CircleCheck aria-hidden="true" className="size-4 shrink-0" />
              {success}
            </p>
          )}
          {network.mobile && network.canReconnect && (
            <div className="space-y-2">
              <Button
                type="button"
                className="min-h-11"
                disabled={busy}
                onClick={() => run(() => local<void>("network.reconnect", {}))}
              >
                <QrCode aria-hidden="true" />
                {tr("Connect computer")}
              </Button>
              <p className="ui-hint text-xs">
                {connected
                  ? tr(
                      "To add another server to this network, choose Add computer or server on the owner computer.",
                    )
                  : tr(
                      "Open Inf on a paired computer. If access was revoked, choose Connect phone there and scan the new QR code.",
                    )}
              </p>
            </div>
          )}
          {phone && network.owner && (
            <PhonePairing
              key={phone.id}
              phone={phone.deviceId}
              token={phone.qrToken ?? phone.token}
              expiresAt={phone.expiresAt}
              approval={phoneRequest && approval(phoneRequest)}
              fallback={
                <InvitationCode
                  token={phone.token}
                  busy={busy}
                  clear={() => resolvePairing(phone.id)}
                />
              }
              busy={busy}
              cancel={() => resolvePairing(phone.id)}
              error={notice || failure}
              lan={!!phone.lanAddress}
              connected={network.relayConnected}
              loopback={!!network.relayUrl?.startsWith("ws:")}
            />
          )}
          {network.owner &&
            invitation?.role === "node" &&
            !pending.some((p) => p.id === invitation.id) && (
              <ComputerInvite
                key={invitation.id}
                invitation={invitation}
                busy={busy}
                clear={() => resolvePairing(invitation.id)}
              />
            )}
          {!network.configured && fingerprint ? (
            <section className="ui-card space-y-3 p-4">
              <h3 className="ui-heading">
                {tr("Confirm on the other computer")}
              </h3>
              <p className="ui-hint">
                {tr(
                  "Compare all seven emoji in order. If they match, choose Approve pairing on the computer that created the invitation.",
                )}
              </p>
              <Fingerprint value={fingerprint} />
              <p className="text-xs text-muted-foreground" role="status">
                {tr("Waiting for approval…")}
              </p>
            </section>
          ) : (
            !invitation &&
            (canInvite || (network.mobile && !network.configured)) &&
            (setupMode ? (
              <SetupForm
                key={setupMode}
                mode={setupMode}
                network={network}
                busy={busy}
                back={() => setup()}
                submit={({ name, relay, token, terminal, lanAddress }) =>
                  run(async () => {
                    if (setupMode === "create") {
                      await createNetwork(name, relay);
                      setMode(undefined);
                      setSuccess(
                        "Network created. You can now invite other devices.",
                      );
                    } else if (setupMode === "join") {
                      const result = await local<{ fingerprint: string }>(
                        "network.join",
                        { token },
                      );
                      setFingerprint(result.fingerprint);
                      setMode(undefined);
                    } else if (setupMode === "phone") {
                      await invite("client", { lanAddress });
                    } else {
                      await invite("node", { name, terminal, lanAddress });
                    }
                  })
                }
              />
            ) : (
              <AddDevices
                configured={network.configured}
                busy={busy}
                show={setup}
                phone={() =>
                  localAddress(network)
                    ? setup("phone")
                    : run(() => invite("client"))
                }
              />
            ))
          )}
        </>
      )}
      {problem && !phone && !revoke && (
        <p role="alert" className="text-danger wrap-anywhere">
          {problem}
        </p>
      )}
      {network && (!network.mobile || network.configured) && (
        <>
          <Machines
            network={network}
            onSelect={switchTo}
            busy={busy}
            onRevoke={onRevoke}
            onRename={onRename}
          />
          {network.mobile ? (
            <PhoneList phones={[{ deviceId: network.deviceId }]} busy={busy} />
          ) : (
            phones.length > 0 && (
              <PhoneList
                phones={phones}
                busy={busy}
                onRevoke={onRevoke}
                onRename={onRename}
              />
            )
          )}
          {!network.mobile && network.configured && (
            <NetworkDetails network={network} />
          )}
        </>
      )}
      {revoke && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!busy && !open) setRevoke(undefined);
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle className="wrap-anywhere">
                {tr("Revoke access for")} {names.get(revoke) ?? revoke}?
              </DialogTitle>
              <DialogDescription>
                {tr(
                  "This device will lose access to the network. To reconnect, it will need a new invitation.",
                )}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                variant="outline"
                type="button"
                disabled={busy}
                onClick={() => setRevoke(undefined)}
              >
                {tr("Cancel")}
              </Button>
              <Button
                type="button"
                disabled={busy}
                variant="destructive"
                onClick={() =>
                  run(async () => {
                    if (selected === revoke) await selectNode(null);
                    await local("network.revoke", { deviceId: revoke });
                    setRevoke(undefined);
                  })
                }
              >
                {tr("Revoke access")}
              </Button>
            </DialogFooter>
            {notice && (
              <p role="alert" className="text-destructive">
                {notice}
              </p>
            )}
          </DialogContent>
        </Dialog>
      )}
    </>
  );
  if (inline) return content;
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-pressed={open || showing}
        data-rail-group="bottom"
        className="relative isolate size-11 rounded-xl text-muted-foreground aria-pressed:text-primary-foreground md:size-9 md:rounded-lg"
        aria-label={tr("Devices")}
        title={[
          tr("Devices"),
          name,
          tr(offline ? "Offline" : state ? "Connected" : "Connecting"),
        ].join(" · ")}
        onClick={show}
      >
        {(open || showing) && (
          <span className="ui-pop pointer-events-none absolute inset-0 -z-10 rounded-[inherit] bg-primary" />
        )}
        <MonitorSmartphone
          className="size-5 md:size-[18px] motion-safe:transition-transform in-aria-pressed:scale-110"
          aria-hidden="true"
        />
        {(offline || state) && (
          <span
            aria-hidden="true"
            className={`absolute right-1.5 bottom-1.5 size-1.5 rounded-full ring-2 ring-(--frame) ${offline ? "bg-danger" : "bg-(--online)"}`}
          />
        )}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent closeLabel={tr("Close devices")} className="sm:max-w-lg">
          <DialogTitle>{tr("Devices")}</DialogTitle>
          {content}
        </DialogContent>
      </Dialog>
    </>
  );
}

export default defineView((ui) => {
  ui.slots.add("workbench.bottom/v1", PhoneConnection);
  const page = ui.pages.register({
    area: settingsArea,
    id: "devices",
    render: function DevicesSettings({ active }: PageProps) {
      return active ? (
        <Devices page={page} inline closeDrawer={() => {}} />
      ) : null;
    },
  });
  ui.slots.add<{ closeDrawer(): void }>(
    "workbench.node/v1",
    ({ closeDrawer }) => <Devices page={page} closeDrawer={closeDrawer} />,
  );
  ui.navigation.add(settingsArea, {
    id: "devices",
    label: "Inf Devices",
    group: "Shortcuts",
    icon: devices,
    page,
    order: -20,
  });
});
