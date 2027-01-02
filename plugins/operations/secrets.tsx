import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import {
  LockKeyhole,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Send,
  Server,
  Trash2,
} from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@inf.codes/ui/components/native-select";
import { type PageProps, useCore, useI18n } from "@inf.codes/ui-runtime";
import { useEffect, useRef, useState } from "react";
import { useNetwork } from "./shared";

type Reference = { set: string; key: string };
type Entry = Reference & { revision: number; configured: boolean };
type Peer = { deviceId: string; online: boolean };
type Action =
  | { kind: "add"; entry?: undefined }
  | { kind: "edit" | "remove"; entry: Entry }
  | { kind: "share"; entry?: Entry };
type Result = { text: string; removal?: Entry };

const name = (value: string) =>
  /^[a-zA-Z0-9._-]{1,96}$/.test(value) && value !== "." && value !== "..";
const label = (entry: Reference) => `${entry.set}/${entry.key}`;
const access =
  "Plugins can use a secret only if they declare access to its exact set and key.";

function SecretDialog({
  action,
  peers,
  close,
  refresh,
}: {
  action: Action;
  peers: Peer[];
  close: (result?: Result) => void;
  refresh: () => void;
}) {
  const { t: tr } = useI18n("ui");
  const { local } = useCore();
  const { entry, kind } = action;
  const sharing = kind === "share";
  const [key, setKey] = useState(entry?.key ?? "");
  const [set, setName] = useState(entry?.set ?? "personal");
  const [target, setTarget] = useState(peers[0]?.deviceId ?? "");
  const peer = peers.find((item) => item.deviceId === target);
  const [status, setStatus] = useState<Entry | undefined>(entry);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const [check, setCheck] = useState(0);
  const writing = useRef(false);
  const password = useRef<HTMLInputElement>(null);
  const valid = name(key) && name(set);
  const invalid = (key && !name(key)) || (set && !name(set));

  useEffect(() => {
    if (!sharing || !valid) return;
    let active = true;
    const timer = setTimeout(() => {
      local<Entry>("secrets.status", { set, key }).then(
        (next) => {
          if (active) setStatus(next);
        },
        () => {
          if (active) setError("Could not check the local secret.");
        },
      );
    }, 180);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [sharing, valid, local, key, set, check]);

  function reset() {
    setNotice("");
    setError("");
    setStatus(undefined);
  }
  async function change(
    operation: "save" | "remove" | "grant" | "revoke" | "share",
  ) {
    if (!valid || writing.current || stale) return;
    writing.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    const reference = { set, key };
    try {
      if (operation === "save") {
        // A missing value may still have a tombstone revision. Never turn
        // "Add" into an overwrite, even if another window just created it.
        const current =
          entry ?? (await local<Entry>("secrets.status", reference));
        if (!entry && current.configured) {
          setError("This key already exists. Use Edit to replace its value.");
          refresh();
          return;
        }
        const field = password.current;
        if (!field) return;
        if (
          !field.value ||
          new TextEncoder().encode(field.value).byteLength > 16384
        ) {
          setError("Enter a value up to 16 KB.");
          return;
        }
        // Never put values in React state, notifications, or storage.
        const saved = local<Entry>("secrets.set", {
          ...reference,
          expectedRevision: current.revision,
          value: field.value,
        });
        field.value = "";
        await saved;
        close({ text: `Saved ${label(reference)} on this computer.` });
      } else if (operation === "remove" && entry) {
        const removal = await local<Entry>("secrets.remove", {
          ...reference,
          expectedRevision: entry.revision,
        });
        close({
          text: `Removed ${label(reference)} from this computer.`,
          removal,
        });
      } else if (operation === "share" && peer?.online && status?.revision) {
        await local("secrets.share", {
          ...reference,
          peer: peer.deviceId,
          expectedRevision: status.revision,
        });
        setNotice(`Sent revision ${status.revision} to ${peer.deviceId}.`);
      } else if ((operation === "grant" || operation === "revoke") && peer) {
        const enabled = operation === "grant";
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
      // A transport error may contain request data. Only use its code.
      if (
        reason &&
        typeof reason === "object" &&
        "code" in reason &&
        reason.code === "revision_conflict"
      ) {
        setStale(!sharing);
        setError(
          sharing
            ? "Revisions differ. Check the key on both computers."
            : "This key changed. Close this dialog and review the current revision.",
        );
        refresh();
      } else {
        setError(
          operation === "share"
            ? "Delivery failed. Check the receiving computer and its allowed source."
            : "Could not update this secret. Check the key and local store.",
        );
      }
    } finally {
      if (password.current) password.current.value = "";
      setBusy(false);
      writing.current = false;
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !writing.current) close();
      }}
    >
      <DialogContent
        showCloseButton={!busy}
        className="grid-cols-[minmax(0,1fr)] sm:max-w-md"
      >
        <DialogHeader className="pr-6">
          <DialogTitle>
            {
              {
                add: "Add secret",
                edit: "Edit secret",
                remove: "Remove secret?",
                share: "Secret sharing",
              }[kind]
            }
          </DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {kind === "remove"
              ? `Remove ${label(entry)} from this computer? Other computers keep their copy until you send the removal.`
              : sharing
                ? tr(
                    "On the receiving computer, allow the sender as a source for this key before sending it.",
                  )
                : kind === "edit"
                  ? tr("Enter a replacement. The current value stays hidden.")
                  : access}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid min-w-0 gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!sharing) void change(kind === "remove" ? "remove" : "save");
          }}
        >
          {kind !== "remove" &&
            (entry ? (
              <div className="rounded-lg bg-muted/50 px-3 py-2 font-mono text-sm wrap-anywhere select-text">
                <span className="text-muted-foreground">{set}/</span>
                {key}
              </div>
            ) : (
              <div className="grid min-w-0 grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-3">
                <Label className="flex-col items-stretch gap-2">
                  {tr("Key")}
                  <Input
                    placeholder="API_TOKEN"
                    spellCheck={false}
                    autoCapitalize="none"
                    autoComplete="off"
                    maxLength={96}
                    required
                    disabled={busy}
                    value={key}
                    onChange={(event) => {
                      reset();
                      setKey(event.currentTarget.value);
                    }}
                  />
                </Label>
                <Label className="flex-col items-stretch gap-2">
                  {tr("Set")}
                  <Input
                    placeholder="personal"
                    spellCheck={false}
                    autoCapitalize="none"
                    autoComplete="off"
                    maxLength={96}
                    required
                    disabled={busy}
                    value={set}
                    onChange={(event) => {
                      reset();
                      setName(event.currentTarget.value);
                    }}
                  />
                </Label>
                {invalid && (
                  <p className="col-span-2 text-xs text-destructive">
                    {tr("Use letters, numbers, underscores, dots or hyphens.")}
                  </p>
                )}
              </div>
            ))}
          {(kind === "add" || kind === "edit") && (
            <Label className="flex-col items-stretch gap-2">
              {entry ? tr("New value") : tr("Value")}
              <Input
                ref={password}
                type="password"
                autoComplete="new-password"
                spellCheck={false}
                autoCapitalize="none"
                required
                disabled={busy || stale}
              />
            </Label>
          )}
          {sharing && (
            <>
              <Label className="flex-col items-stretch gap-2">
                {tr("Other computer")}
                <NativeSelect
                  className="w-full"
                  disabled={busy}
                  value={target}
                  onChange={(event) => {
                    setTarget(event.currentTarget.value);
                    setNotice("");
                    setError("");
                  }}
                >
                  {!peer && (
                    <NativeSelectOption value={target} disabled>
                      {tr("Select a computer")}
                    </NativeSelectOption>
                  )}
                  {peers.map((item) => (
                    <NativeSelectOption
                      key={item.deviceId}
                      value={item.deviceId}
                    >
                      {item.deviceId}
                      {item.online ? "" : " " + tr("(offline)")}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Label>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={!valid || busy || !peer}
                  onClick={() => change("grant")}
                >
                  {tr("Allow source")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={!valid || busy || !peer}
                  onClick={() => change("revoke")}
                >
                  {tr("Revoke source")}
                </Button>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>
                  {status
                    ? `${status.configured ? "Configured" : "Not set"} · Revision ${status.revision}`
                    : valid
                      ? tr("Checking status…")
                      : tr("Enter a key to check its status.")}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy || !valid}
                  onClick={() => {
                    reset();
                    setCheck((n) => n + 1);
                    refresh();
                  }}
                >
                  {tr("Check status")}
                </Button>
              </div>
            </>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          {notice && (
            <p role="status" className="wrap-anywhere text-sm text-brand">
              {notice}
            </p>
          )}
          <DialogFooter>
            <DialogClose
              render={
                <Button type="button" variant="outline" disabled={busy} />
              }
            >
              {sharing || stale ? tr("Done") : tr("Cancel")}
            </DialogClose>
            {sharing ? (
              status &&
              status.revision > 0 && (
                <Button
                  type="button"
                  disabled={busy || !peer?.online}
                  onClick={() => change("share")}
                >
                  <Send aria-hidden />
                  {status.configured ? tr("Send secret") : tr("Send removal")}
                </Button>
              )
            ) : (
              <Button
                type="submit"
                variant={kind === "remove" ? "destructive" : "default"}
                disabled={busy || stale || !valid}
              >
                {kind === "remove" ? tr("Remove secret") : tr("Save secret")}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function SecretList({ peers }: { peers: Peer[] }) {
  const { t: tr } = useI18n("ui");
  const { local } = useCore();
  const [records, setRecords] = useState<Entry[]>();
  const [problem, setProblem] = useState(false);
  const [query, search] = useState("");
  const [action, open] = useState<Action>();
  const [notice, announce] = useState<Result>();
  const [generation, reload] = useState(0);
  const refresh = () => reload((value) => value + 1);
  useEffect(() => {
    let active = true;
    async function read() {
      try {
        const list = await local<Entry[]>("secrets.list", {});
        if (active) {
          setRecords(
            list
              .filter((entry) => entry.configured)
              .sort(
                (a, b) =>
                  a.set.localeCompare(b.set) || a.key.localeCompare(b.key),
              ),
          );
          setProblem(false);
        }
      } catch {
        if (active) setProblem(true);
      }
    }
    void read();
    const timer = setInterval(read, 8000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [generation, local]);
  const filter = query.trim().toLowerCase();
  const groups = new Map<string, Entry[]>();
  for (const entry of records ?? []) {
    if (!label(entry).toLowerCase().includes(filter)) continue;
    if (!groups.has(entry.set)) groups.set(entry.set, []);
    groups.get(entry.set)?.push(entry);
  }
  function finish(result?: Result) {
    open(undefined);
    announce(result);
    if (result && !result.removal) search("");
    refresh();
  }
  return (
    <section className="grid min-w-0 gap-5">
      <p className="ui-hint">
        {access} {tr("Values stay on this computer until you send them.")}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[10rem] flex-1">
          <Search
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            aria-label={tr("Search secrets")}
            placeholder={tr("Search keys or sets")}
            className="pl-8"
            value={query}
            onChange={(event) => search(event.currentTarget.value)}
          />
        </div>
        <Button
          variant="ghost"
          size="icon"
          aria-label={tr("Refresh secrets")}
          title={tr("Refresh secrets")}
          onClick={refresh}
        >
          <RefreshCw />
        </Button>
        <div className="settings-actions flex flex-wrap gap-2">
          {!!peers.length && (
            <Button variant="outline" onClick={() => open({ kind: "share" })}>
              <Server aria-hidden />
              {tr("Sharing")}
            </Button>
          )}
          <Button onClick={() => open({ kind: "add" })}>
            <Plus aria-hidden />
            {tr("Add secret")}
          </Button>
        </div>
      </div>
      {problem && (
        <p role="alert" className="text-sm text-destructive">
          {tr("Could not load secrets. Try refreshing the list.")}
        </p>
      )}
      {notice && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground"
        >
          {notice.text}
          {notice.removal && !!peers.length && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => open({ kind: "share", entry: notice.removal })}
            >
              {tr("Share removal")}
            </Button>
          )}
        </div>
      )}
      {!records && !problem && (
        <p className="ui-hint">{tr("Loading secrets…")}</p>
      )}
      {records && !groups.size && (
        <div className="ui-card grid justify-items-center gap-2 px-4 py-9 text-center">
          {filter ? (
            <Search className="size-5 text-muted-foreground" aria-hidden />
          ) : (
            <LockKeyhole className="size-5 text-muted-foreground" aria-hidden />
          )}
          <p className="font-medium">
            {filter ? tr("No matching secrets") : tr("No secrets yet")}
          </p>
          {filter && (
            <Button variant="link" size="sm" onClick={() => search("")}>
              {tr("Clear search")}
            </Button>
          )}
        </div>
      )}
      {Array.from(groups, ([set, entries]) => (
        <section key={set} className="grid min-w-0 gap-2">
          <h3 className="ui-heading wrap-anywhere">{set}</h3>
          <div className="ui-group">
            {entries.map((entry) => {
              const title = label(entry);
              return (
                <fieldset key={entry.key} className="ui-row" aria-label={title}>
                  <span className="min-w-0 flex-1">
                    <span className="block font-mono text-sm font-medium wrap-anywhere select-text">
                      {entry.key}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      <span className="sr-only">{tr("Hidden value")}</span>
                      <span className="tracking-wider" aria-hidden>
                        ••••••••
                      </span>{" "}
                      {tr("· Revision")} {entry.revision}
                    </span>
                  </span>
                  <span className="flex items-center gap-0.5 text-muted-foreground">
                    <Button
                      variant="ghost"
                      size="icon"
                      title={tr("Edit secret")}
                      aria-label={`Edit ${title}`}
                      onClick={() => open({ kind: "edit", entry })}
                    >
                      <Pencil />
                    </Button>
                    {!!peers.length && (
                      <Button
                        variant="ghost"
                        size="icon"
                        title={tr("Share secret")}
                        aria-label={`Share ${title}`}
                        onClick={() => open({ kind: "share", entry })}
                      >
                        <Send />
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="icon"
                      title={tr("Remove secret")}
                      aria-label={`Remove ${title}`}
                      className="hover:text-destructive"
                      onClick={() => open({ kind: "remove", entry })}
                    >
                      <Trash2 />
                    </Button>
                  </span>
                </fieldset>
              );
            })}
          </div>
        </section>
      ))}
      {action && (
        <SecretDialog
          action={action}
          peers={peers}
          close={finish}
          refresh={refresh}
        />
      )}
    </section>
  );
}

export function Secrets({ active }: PageProps) {
  const { selected } = useCore();
  const visible = active && selected === null;
  const network = useNetwork(visible);
  return visible && network && !network.mobile ? (
    <SecretList peers={network.peers.filter((item) => item.role === "node")} />
  ) : null;
}
