import { Button } from "@inf.codes/ui/components/button";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@inf.codes/ui/components/native-select";
import { type PageProps, useCore } from "@inf.codes/ui-runtime";
import { useEffect, useRef, useState } from "react";
import { useNetwork } from "./shared";

type Reference = { plugin: string; set: string; key: string };
type Status = { revision: number; configured: boolean };
type Node = { deviceId: string; online: boolean };

function Editor({ reference, peers }: { reference: Reference; peers: Node[] }) {
  const { local } = useCore();
  const input = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<Status>();
  const [review, setReview] = useState(false);
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [failure, setFailure] = useState("");
  const [revision, reload] = useState(0);
  const peer = peers.find((item) => item.deviceId === target) ?? peers[0];
  const { plugin, set, key } = reference;

  useEffect(() => {
    let stopped = false;
    const timer = setTimeout(() => {
      local<Status>("secrets.status", { plugin, set, key }).then(
        (metadata) => {
          if (!stopped) setStatus(metadata);
        },
        () => {
          if (!stopped) setFailure("Check the secret name and local store.");
        },
      );
    }, 200);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [local, plugin, set, key, revision]);

  async function change(kind: "set" | "remove" | "share" | "grant" | "deny") {
    if (!status || busy) return;
    setBusy(true);
    setReview(false);
    setFailure("");
    setNotice("");
    const args = { ...reference, expectedRevision: status.revision };
    try {
      if (kind === "set" && input.current) {
        // Keep values out of React state, history, status responses and logs.
        const request = local<Status>("secrets.set", {
          ...args,
          value: input.current.value,
        });
        input.current.value = "";
        setStatus(await request);
        setNotice("Saved on this computer.");
      } else if (kind === "remove") {
        setStatus(await local<Status>("secrets.remove", args));
        setNotice("Removed from this computer.");
      } else if (kind === "share" && peer) {
        await local("secrets.share", { ...args, peer: peer.deviceId });
        setNotice(`Sent revision ${status.revision} to ${peer.deviceId}.`);
      } else if (peer) {
        const enabled = kind === "grant";
        await local("secrets.grant", {
          ...reference,
          peer: peer.deviceId,
          enabled,
        });
        setNotice(
          enabled
            ? `Accepting updates from ${peer.deviceId}.`
            : `Stopped accepting updates from ${peer.deviceId}.`,
        );
      }
    } catch (reason) {
      // The input must never be reflected by an exception from a transport.
      const conflict =
        reason &&
        typeof reason === "object" &&
        "code" in reason &&
        reason.code === "revision_conflict";
      setFailure(
        conflict
          ? "The secret changed. Check its current status before retrying."
          : kind === "share"
            ? "Delivery failed. Check the receiving node and its allowed source."
            : "Operation failed. Check the name, status and local secret store.",
      );
    } finally {
      if (input.current) input.current.value = "";
      setBusy(false);
    }
  }

  return (
    <>
      <div className="flex items-center justify-between gap-2 text-[12px]">
        <span className="text-dim">
          {status
            ? `${status.configured ? "Configured" : "Not set"} · Revision ${status.revision}`
            : "Checking status…"}
        </span>
        <Button
          variant="ghost"
          type="button"
          className="shrink-0 text-brand"
          disabled={busy}
          onClick={() => {
            setFailure("");
            setNotice("");
            setStatus(undefined);
            reload((n) => n + 1);
          }}
        >
          Check status
        </Button>
      </div>
      {status && (
        <>
          <form
            className="flex flex-col gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void change("set");
            }}
          >
            <Label className="flex-col items-stretch gap-1">
              New value
              <Input
                ref={input}
                type="password"
                autoComplete="new-password"
                spellCheck={false}
                required
                disabled={busy}
              />
            </Label>
            <div className="flex items-center gap-3">
              <Button type="submit" disabled={busy}>
                Save secret
              </Button>
              {status.configured && (
                <Button
                  type="button"
                  disabled={busy}
                  variant="destructive"
                  size="sm"
                  onClick={() => setReview(true)}
                >
                  Remove
                </Button>
              )}
            </div>
          </form>
          {review && (
            <div className="flex flex-wrap gap-3 rounded-lg bg-nav p-3">
              <p>Remove this value from this computer?</p>
              <Button
                type="button"
                disabled={busy}
                variant="destructive"
                size="sm"
                onClick={() => change("remove")}
              >
                Confirm removal
              </Button>
              <Button
                variant="ghost"
                type="button"
                onClick={() => setReview(false)}
              >
                Cancel
              </Button>
            </div>
          )}
          {peer && (
            <section className="space-y-2 border-t border-line pt-3">
              <h4 className="m-0 text-[13px] font-[550]">
                Share between nodes
              </h4>
              <p className="text-[12px] text-dim">
                On the receiving computer, allow the sender as the source for
                this key. Then send the current revision from the source.
              </p>
              <Label className="flex-col items-stretch gap-1">
                Other node
                <NativeSelect
                  className="w-full"
                  disabled={busy}
                  value={peer.deviceId}
                  onChange={(e) => setTarget(e.target.value)}
                >
                  {peers.map((item) => (
                    <NativeSelectOption
                      key={item.deviceId}
                      value={item.deviceId}
                    >
                      {item.deviceId}
                      {item.online ? "" : " (offline)"}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Label>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => change("grant")}
                >
                  Allow source
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => change("deny")}
                >
                  Revoke source
                </Button>
                {status.revision > 0 && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy || !peer.online}
                    onClick={() => change("share")}
                  >
                    {status.configured ? "Send secret" : "Send removal"}
                  </Button>
                )}
              </div>
            </section>
          )}
        </>
      )}
      {notice && (
        <p role="status" className="wrap-anywhere text-[12px] text-brand">
          {notice}
        </p>
      )}
      {failure && (
        <p role="alert" className="text-[12px] text-danger">
          {failure}
        </p>
      )}
    </>
  );
}

function SecretForm() {
  const { state } = useCore();
  const network = useNetwork(true);
  const [selected, setSelected] = useState("");
  const [set, setName] = useState("personal");
  const [key, setKey] = useState("");
  if (!state || !network || network.mobile) return null;
  const plugins = state.plugins.map((p) => p.id).sort();
  const plugin = selected || plugins[0];
  const reference = { plugin, set: set.trim(), key: key.trim() };
  return (
    <section className="flex flex-col gap-3">
      <h3 className="m-0 text-[15px] font-[550]">Secrets</h3>
      <p className="text-[12px] text-dim">
        Values stay on this computer until you send a revision to a paired node.
      </p>
      <Label className="flex-col items-stretch gap-1">
        Plugin
        <NativeSelect
          className="w-full"
          value={plugin}
          onChange={(e) => setSelected(e.target.value)}
        >
          {plugins.map((id) => (
            <NativeSelectOption key={id}>{id}</NativeSelectOption>
          ))}
        </NativeSelect>
      </Label>
      <div className="grid grid-cols-2 gap-3">
        <Label className="flex-col items-stretch gap-1">
          Set
          <Input value={set} onChange={(e) => setName(e.target.value)} />
        </Label>
        <Label className="flex-col items-stretch gap-1">
          Key
          <Input
            autoCapitalize="none"
            spellCheck={false}
            value={key}
            placeholder="TOKEN"
            onChange={(e) => setKey(e.target.value)}
          />
        </Label>
      </div>
      {!!plugin && reference.set && reference.key && (
        <Editor
          key={JSON.stringify(reference)}
          reference={reference}
          peers={network.peers.filter((item) => item.role === "node")}
        />
      )}
    </section>
  );
}
export function Secrets({ active }: PageProps) {
  const { selected } = useCore();
  return active && selected === null ? <SecretForm /> : null;
}
