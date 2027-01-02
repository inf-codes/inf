import { Button } from "@inf.codes/ui/components/button";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import { useCore, useI18n } from "@inf.codes/ui-runtime";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { validGatewayToken } from "./account";
import type { SignIn, SignInPrompt, SignInResult, Status } from "./protocol";

export type Attempt = {
  action: "browser" | "device";
  expectedRevision: number;
  secretRevision: number;
};

// Mounted only after an explicit local click. The helper owns the browser
// callback. Navigating away cancels the ticket even when start is still in flight.
export function SignInPanel({
  attempt,
  finish,
  cancel,
  useDevice,
}: {
  attempt: Attempt;
  finish: (result: { connected: Status } | { error: unknown }) => void;
  cancel: () => void;
  useDevice: () => void;
}) {
  const { t: tr } = useI18n("ui");
  const { local } = useCore();
  const [prompt, display] = useState<SignInPrompt>();
  const complete = useEffectEvent(finish);
  useEffect(() => {
    let active = true;
    let ticket: SignIn | undefined;
    let timer: number;
    const call = <T,>(action: string, id?: string) =>
      local<T>("plugin.call", {
        plugin: "inf.dots",
        method: "authorize",
        params: { ...attempt, action, ...(id && { id }) },
      });
    const abort = () => {
      if (ticket) void call("cancel", ticket.id).catch(() => {});
      ticket = undefined;
    };
    async function check() {
      try {
        if (!ticket) {
          ticket = await call<SignIn>(attempt.action);
          if (!active) return abort();
          display(ticket.prompt);
        } else {
          if (Date.now() >= ticket.prompt.expiresAt) throw Error();
          const result = await call<SignInResult>("poll", ticket.id);
          if (!active) return;
          if ("connected" in result) {
            ticket = undefined;
            complete(result);
            return;
          }
          if (!("pending" in result)) throw Error();
        }
        timer = window.setTimeout(check, 1000);
      } catch (error) {
        abort();
        if (active) complete({ error });
      }
    }
    timer = window.setTimeout(check, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
      abort();
    };
  }, [attempt, local]);
  return (
    <div className="ui-row">
      <div className="grid min-w-0 flex-[1_1_12rem] gap-1" role="status">
        {!prompt ? (
          <p className="text-sm">{tr("Opening ChatGPT…")}</p>
        ) : prompt.mode === "browser" ? (
          <>
            <p className="text-sm font-medium">
              {tr("Check your browser to finish signing in.")}
            </p>
            <p className="ui-hint">
              {tr("Inf will connect automatically after you confirm.")}
            </p>
          </>
        ) : (
          <>
            <p className="text-sm font-medium">
              {tr("Enter this code at auth.openai.com/codex/device")}
            </p>
            <code
              dir="ltr"
              className="select-all text-lg font-medium tracking-wide"
            >
              {prompt.code}
            </code>
            <p className="ui-hint">{tr("Keep this code private.")}</p>
          </>
        )}
      </div>
      <div className="settings-actions flex flex-wrap gap-2">
        {prompt?.mode === "browser" && (
          <Button variant="ghost" onClick={useDevice}>
            {tr("Use a device code")}
          </Button>
        )}
        <Button variant="outline" onClick={cancel}>
          {tr("Cancel")}
        </Button>
      </div>
    </div>
  );
}

// Only an operator-pinned gateway build has the permission to show this form.
export function GatewayToken({
  busy,
  connect,
  cancel,
}: {
  busy: boolean;
  connect: (value: string) => void;
  cancel?: () => void;
}) {
  const { t: tr } = useI18n("ui");
  const id = useId();
  const token = useRef<HTMLInputElement>(null);
  const [invalid, setInvalid] = useState(false);
  useEffect(() => token.current?.focus(), []);
  return (
    <form
      className="grid min-w-0 gap-4 py-4"
      autoComplete="off"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (busy || !token.current) return;
        const value = token.current.value.trim();
        if (!validGatewayToken(value)) {
          setInvalid(true);
          token.current.focus();
          return;
        }
        token.current.value = "";
        connect(value);
      }}
    >
      <div className="grid min-w-0 gap-2">
        <Label htmlFor={id}>{tr("Gateway token")}</Label>
        <Input
          id={id}
          ref={token}
          required
          disabled={busy}
          type="password"
          dir="ltr"
          autoComplete="off"
          spellCheck={false}
          aria-invalid={invalid}
          aria-describedby={`${id}-hint`}
          onInput={() => setInvalid(false)}
          className="h-11 sm:h-9"
        />
        <p
          id={`${id}-hint`}
          role={invalid ? "alert" : undefined}
          className={invalid ? "text-sm text-destructive" : "ui-hint"}
        >
          {tr("Enter the gateway token supplied by your operator.")}
        </p>
      </div>
      <div className="settings-actions flex flex-wrap gap-2">
        <Button type="submit" disabled={busy}>
          {busy ? tr("Connecting…") : tr("Save and connect")}
        </Button>
        {cancel && (
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            onClick={cancel}
          >
            {tr("Cancel")}
          </Button>
        )}
      </div>
    </form>
  );
}
