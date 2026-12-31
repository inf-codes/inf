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
  ChevronRight,
  MonitorSmartphone,
  QrCode,
} from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@inf.codes/ui/components/native-select";
import { Textarea } from "@inf.codes/ui/components/textarea";
import {
  defineView,
  errorMessage,
  type Network,
  type PageProps,
  useArea,
  useCore,
} from "@inf.codes/ui-runtime";
import { useEffect, useRef, useState } from "react";

import { pairingEmoji } from "../../packages/transport/pairing";
import { Machines, PhoneList } from "./machines";
import { PhonePairing } from "./phone";

type Peer = Network["peers"][number];
interface Invite {
  id: string;
  deviceId: string;
  role: Peer["role"];
  token: string;
  qrToken: string;
  expiresAt: number;
}
type Request = Omit<Invite, "token" | "qrToken"> & { fingerprint: string };

function Fingerprint({ value }: { value: string }) {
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
        <summary className="cursor-pointer">Full fingerprint</summary>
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
  const [verified, verify] = useState(false);
  return (
    <section className="ui-card space-y-3 p-4">
      <h3 className="ui-heading wrap-anywhere">
        Pair {item.deviceId} · {item.role}
      </h3>
      <p className="text-xs text-muted-foreground">
        Compare all seven emoji in order on both devices.
      </p>
      <Fingerprint value={item.fingerprint} />
      <Label className="flex items-center gap-2">
        <Checkbox
          checked={verified}
          onCheckedChange={verify}
          aria-label="The emoji match"
        />
        The emoji match
      </Label>
      <div className="flex items-center gap-4">
        <Button type="button" disabled={busy || !verified} onClick={approve}>
          Approve pairing
        </Button>
        <Button
          variant="ghost"
          type="button"
          className="text-danger"
          disabled={busy}
          onClick={cancel}
        >
          Reject
        </Button>
      </div>
    </section>
  );
}

function Connecting({ token, clear }: { token: string; clear(): void }) {
  const [copied, setCopied] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  return (
    <div className="space-y-2">
      <p>Paste this one-time token on the joining device within two minutes.</p>
      <Textarea
        className="resize-none font-mono text-[11px]"
        rows={3}
        aria-label="Invitation token"
        readOnly
        ref={field}
        value={token}
        onFocus={(event) => event.currentTarget.select()}
      />
      <div className="flex items-center gap-4">
        <Button
          type="button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(token);
              setCopied(true);
            } catch {
              field.current?.focus();
              field.current?.select();
            }
          }}
        >
          {copied ? "Copied" : "Copy token"}
        </Button>
        <Button variant="ghost" type="button" onClick={clear}>
          Cancel invitation
        </Button>
      </div>
    </div>
  );
}

const settingsPage = "inf.settings/settings";
const settingsArea = "settings.pages/v1";

function Devices({
  page,
  closeDrawer,
  inline = false,
}: {
  page: string;
  inline?: boolean;
  closeDrawer(): void;
}) {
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
  const [pending, setPending] = useState<Request[]>([]);
  const [revoke, setRevoke] = useState<string>();
  const [mode, setMode] = useState<"create" | "join">("create");
  const [device, setDevice] = useState("");
  const [relay, setRelay] = useState<string>();
  const endpoint = relay ?? network?.relayUrl ?? "";
  const [token, setToken] = useState("");
  const [role, setRole] = useState<Peer["role"]>("node");
  const [fingerprint, setFingerprint] = useState("");
  const [invitation, setInvitation] = useState<Invite>();
  const phone = invitation?.role === "client" ? invitation : undefined;
  const session = useRef(0);
  const activePhone = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!open) {
      setInvitation((previous) =>
        previous?.role === "client" ? undefined : previous,
      );
      return;
    }
    return () => {
      session.current++;
      const id = activePhone.current;
      activePhone.current = undefined;
      if (id) void local("network.cancel", { id }).catch(() => {});
    };
  }, [open, local]);
  const active = network?.peers.find((peer) => peer.deviceId === selected);
  const offline = !!error || active?.online === false;
  const name =
    selected ?? (network?.mobile ? "Choose a node" : "This computer");
  const prompted = useRef(false);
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
    if (network?.mobile && !selected && !prompted.current) {
      prompted.current = true;
      // A second modal sheet would make the pairing dialog inert.
      closeDrawer();
      setOpen(true);
    } else if (network?.mobile && selected && prompted.current) {
      prompted.current = false;
      setOpen(false);
      closeDrawer();
    }
  }, [network?.mobile, selected, closeDrawer, inline]);
  useEffect(() => {
    if (!open) {
      setNotice("");
      setRevoke(undefined);
      setToken("");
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
        if (next.configured || next.pairingError) setFingerprint("");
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
    const timeout = setTimeout(
      () => {
        activePhone.current = undefined;
        setInvitation(undefined);
        setNotice("Invitation expired. Create a new invitation to try again.");
      },
      Math.max(0, invitation.expiresAt * 1000 - Date.now()),
    );
    return () => clearTimeout(timeout);
  }, [invitation]);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setNotice("");
    try {
      await action();
    } catch (reason) {
      setNotice(errorMessage(reason));
    } finally {
      setBusy(false);
      update((n) => n + 1);
    }
  }

  async function createNetwork() {
    const created = await local<Network>("network.create", {
      deviceId: device.trim() || "desktop",
      ...(relay === undefined ? {} : { relayUrl: relay.trim() }),
    });
    setNetwork(created);
    setDevice("");
    return created;
  }

  async function invite(client: Peer["role"], quick = false) {
    if (!network) return;
    const current = session.current;
    const owner = network.configured ? network : await createNetwork();
    if (session.current !== current) return;
    let deviceId = device.trim();
    if (quick && (!network.configured || !deviceId)) {
      const taken = new Set([
        owner.deviceId,
        ...owner.peers.map((p) => p.deviceId),
        ...pending.map((p) => p.deviceId),
      ]);
      deviceId = "phone";
      for (let i = 2; taken.has(deviceId); i++) deviceId = `phone-${i}`;
    }
    const next = await local<Invite>("network.invite", {
      deviceId,
      role: client,
    });
    if (current !== session.current) {
      await local("network.cancel", { id: next.id });
      return;
    }
    if (next.role === "client") activePhone.current = next.id;
    setInvitation(next);
    setDevice("");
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
      if (approved)
        await local("network.approve", { id, fingerprint: approved });
      else await local("network.cancel", { id });
      if (invitation?.id === id) {
        activePhone.current = undefined;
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
  const content = (
    <>
      {network && (
        <>
          {!network.mobile || network.configured ? (
            <p className={inline ? "ui-hint md:-mt-3" : "ui-hint"}>
              {network.mobile
                ? "Select a computer to open its projects and chats."
                : "Select a computer, check connections and pair phones."}
            </p>
          ) : null}
          {network.mobile && network.canReconnect && (
            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="button"
                className="min-h-11"
                disabled={busy}
                onClick={() => run(() => local<void>("network.reconnect", {}))}
              >
                <QrCode aria-hidden="true" />
                Connect computer
              </Button>
              {!network.peers.some(
                (peer) => peer.role === "node" && peer.online,
              ) && (
                <p className="ui-hint min-w-0 flex-1 basis-48">
                  If access was revoked, scan a new QR code from Connect phone
                  on your computer.
                </p>
              )}
            </div>
          )}
          <Machines
            network={network}
            onSelect={switchTo}
            busy={busy}
            onRevoke={onRevoke}
          />
          {network.mobile && network.configured ? (
            <section className="space-y-3">
              <h3 className="ui-heading">This phone</h3>
              <PhoneList
                phones={[{ deviceId: network.deviceId }]}
                busy={busy}
              />
            </section>
          ) : !network.mobile &&
            (phones.length > 0 || network.owner || !network.configured) ? (
            <section className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="ui-heading">Phones</h3>
                {(network.owner || !network.configured) && (
                  <Button
                    type="button"
                    className="min-h-10 sm:min-h-8"
                    disabled={
                      busy ||
                      !!invitation ||
                      !!fingerprint ||
                      (!network.configured && !endpoint.trim())
                    }
                    onClick={() => run(() => invite("client", true))}
                  >
                    <QrCode aria-hidden="true" />
                    Connect phone
                  </Button>
                )}
              </div>
              <PhoneList phones={phones} busy={busy} onRevoke={onRevoke} />
            </section>
          ) : null}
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
                Revoke access for {revoke}?
              </DialogTitle>
              <DialogDescription>
                This device will lose access to the network. To reconnect, it
                will need a new invitation.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                variant="outline"
                type="button"
                disabled={busy}
                onClick={() => setRevoke(undefined)}
              >
                Cancel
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
                Revoke access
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
      {network?.owner && (
        <>
          {pending.filter((item) => item.id !== phone?.id).map(approval)}
          {phone ? (
            <PhonePairing
              key={phone.id}
              phone={phone.deviceId}
              token={phone.qrToken ?? phone.token}
              expiresAt={phone.expiresAt}
              approval={phoneRequest && approval(phoneRequest)}
              fallback={
                <Connecting
                  token={phone.token}
                  clear={() => resolvePairing(phone.id)}
                />
              }
              busy={busy}
              cancel={() => resolvePairing(phone.id)}
              error={notice || failure}
              connected={network.relayConnected}
              loopback={!!network.relayUrl?.startsWith("ws:")}
            />
          ) : invitation ? (
            !pending.some((request) => request.id === invitation.id) && (
              <Connecting
                token={invitation.token}
                clear={() => resolvePairing(invitation.id)}
              />
            )
          ) : null}
        </>
      )}
      {network && !network.configured && fingerprint && (
        <div className="ui-card space-y-2 p-4">
          <p>
            Check that the seven emoji appear in the same order on both devices.
          </p>
          <Fingerprint value={fingerprint} />
          <p className="text-xs text-muted-foreground" role="status">
            Waiting for approval…
          </p>
        </div>
      )}
      {network && !fingerprint && (
        <details
          className="group min-w-0 space-y-4 text-sm [&_form]:flex [&_form]:flex-col [&_form]:items-start [&_form]:gap-3"
          open={network.mobile && !network.configured ? true : undefined}
          hidden={network.mobile && network.configured}
        >
          <summary className="flex cursor-pointer list-none items-center gap-1.5 text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
            <ChevronRight
              className="size-4 group-open:rotate-90"
              aria-hidden="true"
            />
            Network settings
          </summary>
          <div className="ui-card space-y-4 p-4">
            {network.configured && (
              <p className="wrap-anywhere text-xs text-muted-foreground">
                Network · {network.networkId}
                {network.relayUrl && (
                  <span className="block">
                    {network.relayUrl} ·{" "}
                    {network.relayConnected ? "Connected" : "Connecting…"}
                  </span>
                )}
              </p>
            )}
            {network.owner && !invitation && (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void run(() => invite(role));
                }}
              >
                <h3 className="ui-heading">Invite a device</h3>
                <Label className="w-full flex-col items-stretch gap-1.5">
                  New device name
                  <Input
                    required
                    value={device}
                    onChange={(event) => setDevice(event.target.value)}
                    placeholder="laptop"
                  />
                </Label>
                <Label className="w-full flex-col items-stretch gap-1.5">
                  Role
                  <NativeSelect
                    className="w-full"
                    value={role}
                    onChange={(event) =>
                      setRole(event.target.value === "node" ? "node" : "client")
                    }
                  >
                    <NativeSelectOption value="node">
                      Node · execute actions
                    </NativeSelectOption>
                    <NativeSelectOption value="client">
                      Client · control nodes
                    </NativeSelectOption>
                  </NativeSelect>
                </Label>
                <Button type="submit" disabled={busy || !device.trim()}>
                  Create invitation
                </Button>
              </form>
            )}
            {!network.configured && (
              <>
                {network.mobile ? (
                  <p>
                    Join a network with a client invitation from your computer.
                  </p>
                ) : (
                  <nav aria-label="Network setup" className="ui-segments">
                    <Button
                      variant="ghost"
                      type="button"
                      className="ui-segment h-9 aria-current:bg-background aria-current:text-foreground aria-current:shadow-sm"
                      aria-current={mode === "create" ? "true" : undefined}
                      onClick={() => setMode("create")}
                    >
                      Create network
                    </Button>
                    <Button
                      variant="ghost"
                      type="button"
                      className="ui-segment h-9 aria-current:bg-background aria-current:text-foreground aria-current:shadow-sm"
                      aria-current={mode === "join" ? "true" : undefined}
                      onClick={() => setMode("join")}
                    >
                      Join network
                    </Button>
                  </nav>
                )}
                {mode === "create" && !network.mobile ? (
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      void run(async () => {
                        await createNetwork();
                      });
                    }}
                  >
                    <Label className="w-full flex-col items-stretch gap-1.5">
                      Device name
                      <Input
                        value={device}
                        onChange={(event) => setDevice(event.target.value)}
                        required
                        placeholder="desktop"
                      />
                    </Label>
                    <Label className="w-full flex-col items-stretch gap-1.5">
                      Relay URL
                      <Input
                        type="url"
                        required
                        spellCheck={false}
                        value={endpoint}
                        onChange={(event) => setRelay(event.target.value)}
                      />
                    </Label>
                    <Button
                      type="submit"
                      disabled={busy || !device.trim() || !endpoint.trim()}
                    >
                      Create
                    </Button>
                  </form>
                ) : (
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      void run(async () => {
                        const result = await local<{ fingerprint: string }>(
                          "network.join",
                          { token: token.trim() },
                        );
                        setFingerprint(result.fingerprint);
                        setToken("");
                      });
                    }}
                  >
                    <Label className="w-full flex-col items-stretch gap-1.5">
                      Invitation token
                      <Input
                        type="password"
                        autoComplete="off"
                        required
                        value={token}
                        onChange={(event) => setToken(event.target.value)}
                      />
                    </Label>
                    <Button type="submit" disabled={busy || !token.trim()}>
                      Join
                    </Button>
                  </form>
                )}
              </>
            )}
          </div>
        </details>
      )}
      {(notice || failure || network?.pairingError) && (
        <p className="wrap-anywhere text-danger" role="alert">
          {notice || failure || network?.pairingError}
        </p>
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
        className="relative isolate size-11 rounded-xl text-muted-foreground aria-pressed:text-primary-foreground md:size-9 md:rounded-lg"
        aria-label="Devices"
        title={`Devices · ${name} · ${offline ? "Offline" : state ? "Connected" : "Connecting"}`}
        onClick={show}
      >
        {(open || showing) && (
          <span className="ui-pop pointer-events-none absolute inset-0 -z-10 rounded-[inherit] bg-primary" />
        )}
        <MonitorSmartphone
          className="size-5 md:size-[18px] motion-safe:transition-transform in-aria-pressed:scale-110"
          aria-hidden="true"
        />
        {offline && (
          <span className="absolute right-1 bottom-1 size-2 rounded-full bg-danger" />
        )}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent closeLabel="Close devices" className="sm:max-w-lg">
          <DialogTitle>Devices</DialogTitle>
          {content}
        </DialogContent>
      </Dialog>
    </>
  );
}

export default defineView((ui) => {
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
