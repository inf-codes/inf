import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import { ArrowUpRight, Plus } from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import { errorMessage, useCore, useI18n } from "@inf.codes/ui-runtime";
import { useEffect, useState } from "react";

interface Profiles {
  current: string | null;
  profiles: string[];
}

// Only the app that owns the local window can open an isolated Core profile.
export function JoinNetwork() {
  const { t: tr } = useI18n("ui");
  const { local } = useCore();
  const [open, setOpen] = useState(false);
  const [profiles, setProfiles] = useState<Profiles>();
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const reserved = /^(?:con|aux|prn|nul|com[1-9]|lpt[1-9])$/.test(name);
  const valid = /^[a-z0-9_-]{1,40}$/.test(name) && !reserved;
  const duplicate = profiles?.profiles.includes(name);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setError("");
    setProfiles(undefined);
    setName("");
    void local<Profiles>("network.profiles", {})
      .then((result) => {
        if (!Array.isArray(result?.profiles))
          throw Error("Missing network profiles");
        if (live) setProfiles(result);
      })
      .catch(() => {
        if (live)
          setError(
            "Update the desktop app to open a second network on this computer.",
          );
      });
    return () => {
      live = false;
    };
  }, [open, local]);
  async function launch(profile: string | null) {
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      await local("network.openProfile", { name: profile });
      setOpen(false);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  }
  const others =
    profiles?.profiles.filter((item) => item !== profiles.current) ?? [];
  return (
    <>
      <Button
        type="button"
        className="settings-action ml-auto pointer-coarse:h-10"
        variant="outline"
        size="sm"
        onClick={() => setOpen(true)}
      >
        <Plus aria-hidden="true" /> {tr("Join network")}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!busy) setOpen(value);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{tr("Join network")}</DialogTitle>
            <DialogDescription>
              {tr(
                "This computer already belongs to a network. Open a separate window to join another one. Each network keeps its own chats, projects and devices.",
              )}
            </DialogDescription>
          </DialogHeader>
          {profiles && (
            <>
              <form
                className="space-y-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (valid && !duplicate) void launch(name);
                }}
              >
                <Label className="flex-col items-stretch">
                  {tr("New profile name")}
                  <Input
                    placeholder="work"
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    required
                    maxLength={40}
                    aria-invalid={!!name && (!valid || duplicate)}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                  />
                </Label>
                <p className="text-xs text-muted-foreground">
                  {duplicate
                    ? tr("This profile already exists.")
                    : reserved
                      ? tr("This name is reserved.")
                      : tr(
                          "Use lowercase letters, numbers, hyphens or underscores.",
                        )}
                </p>
                <p className="ui-hint">
                  {tr(
                    "Paste the invitation from the other network in the new window.",
                  )}
                </p>
                <Button type="submit" disabled={!valid || duplicate || busy}>
                  {busy ? tr("Opening…") : tr("Open new window")}{" "}
                  <ArrowUpRight />
                </Button>
              </form>
              {(others.length > 0 || profiles.current) && (
                <section className="space-y-1 border-t border-border pt-3">
                  <h3 className="mb-1 text-xs text-muted-foreground">
                    {tr("Other profiles")}
                  </h3>
                  {[...(profiles.current ? [null] : []), ...others].map(
                    (item) => (
                      <Button
                        type="button"
                        variant="ghost"
                        key={item ?? "_main_!"}
                        disabled={busy}
                        className="w-full justify-between"
                        onClick={() => launch(item)}
                      >
                        <span className="truncate">
                          {item ?? tr("Main profile")}
                        </span>
                        <ArrowUpRight />
                      </Button>
                    ),
                  )}
                </section>
              )}
            </>
          )}
          {!profiles && !error && (
            <p role="status">{tr("Loading profiles…")}</p>
          )}
          {error && (
            <p role="alert" className="wrap-anywhere">
              {error}
            </p>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
