import desktop from "@iconify-icons/ph/desktop";
import mobile from "@iconify-icons/ph/device-mobile";
import devices from "@iconify-icons/ph/devices";
import x from "@iconify-icons/ph/x";
import { Button } from "@inf.codes/ui/components/button";
import { Checkbox } from "@inf.codes/ui/components/checkbox";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@inf.codes/ui/components/dialog";
import { QrCode } from "@inf.codes/ui/components/icons";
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
  Icon,
  type Network,
  type PageProps,
  useCore,
} from "@inf.codes/ui-runtime";
import { useEffect, useRef, useState } from "react";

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
    <section className="space-y-2 rounded-[10px] border border-line bg-nav p-3">
      <h3 className="m-0 wrap-anywhere text-[14px] font-[550]">
        Pair {item.deviceId} · {item.role}
      </h3>
      <p className="text-[12px] text-dim">
        Compare this fingerprint with the one displayed on the joining device.
      </p>
      <code className="block wrap-anywhere font-mono text-[14px] font-[600] tracking-[0.5px]">
        {item.fingerprint}
      </code>
      <Label className="flex items-center gap-2">
        <Checkbox
          checked={verified}
          onCheckedChange={verify}
          aria-label="The fingerprints match"
        />
        The fingerprints match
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

function Ping({ peer }: { peer: string | null }) {
  const { local } = useCore();
  const [result, display] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex items-center gap-2 sm:pl-7">
      <Button
        size="sm"
        variant="outline"
        type="button"
        className="min-h-10 sm:min-h-8"
        disabled={busy}
        onClick={async () => {
          const start = performance.now();
          setBusy(true);
          try {
            const identity = await local<{ deviceId: string }>(
              peer === null ? "network.ping" : "network.call",
              peer === null ? {} : { peer, method: "network.ping", params: {} },
            );
            if (!identity.deviceId || (peer && identity.deviceId !== peer))
              throw Error("Identity mismatch");
            display(`${Math.round(performance.now() - start)} ms`);
          } catch {
            display("Could not reach this computer.");
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "Waiting…" : "Ping"}
      </Button>
      <span role="status" className="text-xs text-muted-foreground">
        {result}
      </span>
    </div>
  );
}
function Devices({
  closeDrawer,
  inline = false,
}: {
  inline?: boolean;
  closeDrawer(): void;
}) {
  const { local, state, selected, selectNode, error } = useCore();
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
  const offline = !!error || (!!selected && network && !active?.online);
  const name =
    selected ?? (network?.mobile ? "Choose a node" : "This computer");
  const prompted = useRef(false);
  useEffect(() => {
    if (inline) return;
    const show = () => setOpen(true);
    window.addEventListener("inf:devices", show);
    return () => window.removeEventListener("inf:devices", show);
  }, [inline]);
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
  const peers = network?.peers ?? [];
  const content = (
    <div className="min-w-0 space-y-4 [&_form]:flex [&_form]:flex-col [&_form]:items-start [&_form]:gap-3">
      {inline && (
        <p className="ui-hint md:-mt-3">
          Select a computer to open its projects and chats.
        </p>
      )}
      <div className={inline ? "ui-group" : "space-y-1"}>
        {!network?.mobile && (
          <div className={inline ? "space-y-3 py-4" : "contents"}>
            <Button
              variant="ghost"
              type="button"
              disabled={busy || !selected}
              aria-label="Use this computer"
              aria-current={!selected ? "true" : undefined}
              className="flex w-full items-center justify-start gap-3 p-2 text-left hover:bg-hover disabled:opacity-100 aria-current:bg-selected aria-current:text-brand"
              onClick={() => switchTo(null)}
            >
              <Icon glyph={desktop} size={19} />
              <span className="truncate">
                {network?.configured ? network.deviceId : "This computer"}
              </span>
              <span className="ml-auto text-[11px] text-dim">Local</span>
            </Button>
            {inline && <Ping peer={null} />}
          </div>
        )}
        {network?.mobile && network.configured && (
          <p className="text-dim">
            Choose a computer to open its projects and chats.
          </p>
        )}
        {peers.map((peer) => (
          <div
            key={peer.deviceId}
            className={inline ? "space-y-3 py-4" : "contents"}
          >
            <div className="flex items-center gap-2">
              <Button
                variant="ghost"
                type="button"
                disabled={
                  busy ||
                  peer.role !== "node" ||
                  !peer.online ||
                  peer.deviceId === selected
                }
                aria-label={`Use ${peer.deviceId}`}
                aria-current={peer.deviceId === selected ? "true" : undefined}
                className="flex min-w-0 flex-1 items-center justify-start gap-3 p-2 text-left enabled:hover:bg-hover aria-current:bg-selected aria-current:text-brand aria-current:opacity-100"
                onClick={() => switchTo(peer.deviceId)}
              >
                <Icon
                  glyph={peer.role === "node" ? desktop : mobile}
                  size={19}
                />
                <span className="truncate">{peer.deviceId}</span>
                <span className="ml-auto text-[11px] text-dim">
                  {peer.role} · {peer.online ? "Online" : "Offline"}
                </span>
              </Button>
              {network?.owner && (
                <Button
                  variant="ghost"
                  type="button"
                  disabled={busy}
                  className="shrink-0 p-1 text-[12px] text-danger hover:bg-hover"
                  aria-label={`Revoke ${peer.deviceId}`}
                  onClick={() => setRevoke(peer.deviceId)}
                >
                  Revoke
                </Button>
              )}
            </div>
            {inline && peer.role === "node" && peer.online && (
              <Ping peer={peer.deviceId} />
            )}
          </div>
        ))}
      </div>
      {revoke && (
        <section className="space-y-2 rounded-[10px] bg-nav p-3">
          <p className="wrap-anywhere">Remove {revoke} from this network?</p>
          <div className="flex gap-4">
            <Button
              type="button"
              disabled={busy}
              variant="destructive"
              size="sm"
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
            <Button
              variant="ghost"
              type="button"
              disabled={busy}
              onClick={() => setRevoke(undefined)}
            >
              Cancel
            </Button>
          </div>
        </section>
      )}
      {network?.configured && (
        <p className="wrap-anywhere text-[12px] text-dim">
          Network · {network.networkId}
          {network.relayUrl && (
            <span className="block">
              {network.relayUrl} ·{" "}
              {network.relayConnected ? "Connected" : "Connecting…"}
            </span>
          )}
        </p>
      )}
      {network &&
        !network.mobile &&
        !invitation &&
        !fingerprint &&
        (network.owner || (!network.configured && mode === "create")) && (
          <div className="space-y-2">
            <Button
              type="button"
              className="min-h-10 sm:min-h-8"
              disabled={busy || (!network.configured && !endpoint.trim())}
              onClick={() => run(() => invite("client", true))}
            >
              <QrCode aria-hidden="true" />
              Connect phone
            </Button>
            {!network.configured && (
              <p className="text-xs text-muted-foreground wrap-anywhere">
                Create a private network on {endpoint} and scan a one-time QR
                code.
              </p>
            )}
          </div>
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
          ) : (
            <form
              className="border-t border-line pt-4"
              onSubmit={(event) => {
                event.preventDefault();
                void run(() => invite(role));
              }}
            >
              <h3 className="m-0 text-[14px] font-[550]">Invite a device</h3>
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
        </>
      )}
      {network &&
        !network.configured &&
        (fingerprint ? (
          <div className="space-y-2 rounded-[10px] bg-nav p-3">
            <p>
              Compare this fingerprint with the one on the network owner’s
              device before approving.
            </p>
            <code className="block wrap-anywhere font-mono font-[600]">
              {fingerprint}
            </code>
            <p className="text-[12px] text-dim" role="status">
              Waiting for approval…
            </p>
          </div>
        ) : (
          <>
            {network.mobile ? (
              <p>Join a network with a client invitation from your computer.</p>
            ) : (
              <nav
                aria-label="Network setup"
                className="flex gap-1 border-b border-line"
              >
                <Button
                  variant="ghost"
                  type="button"
                  className="rounded-none border-b-2 border-transparent px-2 py-2 aria-current:border-b-brand aria-current:text-brand"
                  aria-current={mode === "create" ? "true" : undefined}
                  onClick={() => setMode("create")}
                >
                  Create network
                </Button>
                <Button
                  variant="ghost"
                  type="button"
                  className="rounded-none border-b-2 border-transparent px-2 py-2 aria-current:border-b-brand aria-current:text-brand"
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
        ))}
      {(notice || failure || network?.pairingError) && (
        <p className="wrap-anywhere text-danger" role="alert">
          {notice || failure || network?.pairingError}
        </p>
      )}
    </div>
  );
  if (inline) return content;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            aria-pressed={open}
            className="relative isolate size-11 rounded-xl text-muted-foreground aria-pressed:text-primary-foreground md:size-9 md:rounded-lg"
          />
        }
        aria-label="Devices"
        title={`Devices · ${name} · ${offline ? "Offline" : state ? "Connected" : "Connecting"}`}
      >
        {open && (
          <span className="ui-pop pointer-events-none absolute inset-0 -z-10 rounded-[inherit] bg-primary" />
        )}
        <Icon glyph={devices} size={18} />
        {offline && (
          <span className="absolute right-1 bottom-1 size-2 rounded-full bg-danger" />
        )}
      </DialogTrigger>
      <DialogContent
        showCloseButton={false}
        className="max-h-[85dvh] gap-0 overflow-y-auto p-0 sm:max-w-[500px]"
      >
        <header className="sticky top-0 z-1 flex items-center justify-between border-b border-line bg-canvas px-5 py-3">
          <DialogTitle>Devices</DialogTitle>
          <DialogClose
            render={<Button variant="ghost" size="icon-sm" />}
            aria-label="Close devices"
          >
            <Icon glyph={x} />
          </DialogClose>
        </header>
        <div className="min-w-0 p-5">{content}</div>
      </DialogContent>
    </Dialog>
  );
}

function DevicesSettings({ active }: PageProps) {
  return active ? <Devices inline closeDrawer={() => {}} /> : null;
}
export default defineView((ui) => {
  ui.slots.add("workbench.node/v1", Devices);
  const area = "settings.pages/v1";
  const page = ui.pages.register({
    area,
    id: "devices",
    render: DevicesSettings,
  });
  ui.navigation.add(area, {
    id: "devices",
    label: "Devices",
    icon: devices,
    page,
    order: 4,
  });
});
