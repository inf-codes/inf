import { Button } from "@inf.codes/ui/components/button";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import { useCore } from "@inf.codes/ui-runtime";
import { useId, useRef, useState } from "react";
import type { Status } from "./model";

type Props = {
  status: Status;
  checking: boolean;
  check: () => Promise<void>;
};

export function Connect({ status, checking, check }: Props) {
  const { local, selected } = useCore();
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const writing = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  const saved =
    !!status.tokenError ||
    (status.configured && typeof status.revision === "number");
  const expectedRevision =
    typeof status.revision === "number"
      ? status.revision
      : status.tokenRevision;
  const disabled = busy || checking;
  async function save() {
    const input = field.current;
    if (
      !input ||
      selected !== null ||
      disabled ||
      writing.current ||
      expectedRevision === undefined
    )
      return;
    if (!input.value.trim() || /[^\x21-\x7e]/.test(input.value.trim())) {
      fail("Enter a token without spaces or line breaks.");
      return;
    }
    writing.current = true;
    setBusy(true);
    fail("");
    try {
      // Only the local vault receives the value. Never send it in plugin
      // params or keep it in component state, notifications or diagnostics.
      const pending = local("secrets.set", {
        set: "github",
        key: "token",
        expectedRevision,
        value: input.value.trim(),
      });
      input.value = "";
      await pending;
      await check();
    } catch (reason) {
      input.value = "";
      fail(
        reason &&
          typeof reason === "object" &&
          "code" in reason &&
          reason.code === "revision_conflict"
          ? "The token changed elsewhere. Check the connection before trying again."
          : "Could not save the token on this computer. Check the connection and try again.",
      );
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }
  return (
    <section className="github-box">
      <h2 className="text-lg font-semibold">
        {status.configured ? "GitHub connection" : "Connect GitHub"}
      </h2>
      {status.tokenError ? (
        <p role="alert" className="text-destructive">
          {status.tokenError === "rejected"
            ? "GitHub rejected the saved token. Replace it or remove it in Settings → Secrets to use GitHub CLI."
            : "The token is saved, but Inf couldn’t verify it with GitHub. Check your connection and token access."}
        </p>
      ) : status.configured ? (
        <p className="text-muted-foreground">
          {saved
            ? "Using the saved token. Remove it in Settings → Secrets to use GitHub CLI."
            : "Using the active GitHub CLI account on this computer."}
        </p>
      ) : (
        <>
          <p className="text-muted-foreground">
            {status.unavailable
              ? "Inf couldn’t find a trusted GitHub CLI. Install gh on the selected computer and reopen Inf."
              : "Inf couldn’t verify the active GitHub CLI account."}{" "}
            To sign in, run this in the computer’s terminal.
          </p>
          <code className="select-all rounded-lg border bg-muted px-3 py-2">
            gh auth login --hostname github.com
          </code>
        </>
      )}
      <Button
        className="w-fit"
        onClick={() => {
          fail("");
          void check();
        }}
        disabled={disabled}
      >
        {checking ? "Checking…" : "Check connection"}
      </Button>
      {selected === null && expectedRevision !== undefined ? (
        <details
          open={saved || status.configured}
          className="border-t pt-3"
          onToggle={(event) => {
            if (!event.currentTarget.open && field.current)
              field.current.value = "";
          }}
        >
          <summary className="cursor-pointer">
            {saved ? "Replace access token" : "Use an access token"}
          </summary>
          <form
            className="mt-4 grid min-w-0 gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <Label htmlFor={id}>GitHub access token</Label>
            <div className="flex min-w-0 flex-wrap gap-2">
              <Input
                ref={field}
                id={id}
                type="password"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                required
                maxLength={16384}
                disabled={disabled}
                className="min-w-0 flex-[1_1_16rem]"
                placeholder="Paste your token"
                aria-describedby={id + "-description"}
              />
              <Button type="submit" disabled={disabled}>
                {busy
                  ? "Connecting…"
                  : saved
                    ? "Replace and connect"
                    : "Save and connect"}
              </Button>
            </div>
            <p
              className="text-xs text-muted-foreground"
              id={id + "-description"}
            >
              {saved ? "Replaces" : "Saves"} github/token in Secrets on this
              computer. Inf uses it instead of the CLI account until you remove
              it.
            </p>
            {error && (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            )}
          </form>
        </details>
      ) : (
        <p className="border-t pt-3 text-muted-foreground">
          To enter an access token, open GitHub in Inf on the selected computer.
        </p>
      )}
    </section>
  );
}
