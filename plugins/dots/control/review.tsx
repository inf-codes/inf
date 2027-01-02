import { Button } from "@inf.codes/ui/components/button";
import { type Translate, useCore, useI18n } from "@inf.codes/ui-runtime";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { Link } from "../mcp/link";
import { resource } from "../mcp/protocol";
import { available } from "../mcp/provision";
import type { Status } from "../protocol";
import type { Action } from "./commands";

export function actionName(tr: Translate, action: Action) {
  const labels: Record<Action, string> = {
    projects: tr("List workspaces"),
    chats: tr("Find chats"),
    providers: tr("List providers"),
    info: tr("Check chat status"),
    history: tr("Read recent messages"),
    wait: tr("Wait for the agent"),
    queued: tr("Show queued messages"),
    tasks: tr("List tasks"),
    notes: tr("Show notes"),
    create: tr("Create chat"),
    open: tr("Open chat"),
    rename: tr("Rename chat"),
    pin: tr("Pin chat"),
    unpin: tr("Unpin chat"),
    archive: tr("Archive chat"),
    restore: tr("Restore chat"),
    subchat: tr("Create subchat"),
    fork: tr("Fork chat"),
    worktree: tr("Create worktree"),
    provider: tr("Change provider"),
    start: tr("Start a task in a new chat"),
    send: tr("Send to agent"),
    queue: tr("Queue message"),
    steer: tr("Steer agent"),
    stop: tr("Stop agent"),
    retry: tr("Retry turn"),
    addTask: tr("Add task"),
    finishTask: tr("Archive task"),
    restoreTask: tr("Restore task"),
    addNote: tr("Add note"),
  };
  return labels[action];
}

export function AccessPanel({
  data,
  onChange,
  disabled,
  bus,
}: {
  data: Status;
  bus: Link;
  onChange: (enabled: boolean) => void;
  disabled: boolean;
}) {
  const { t: tr } = useI18n("ui");
  const grant = !!data.control;
  const { selected } = useCore();
  const link = useSyncExternalStore(bus.listen, bus.read);
  const local = grant && !!data.connector && selected === null;
  const remote = bus.native(data.mcp);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!local) {
      setReady(false);
      return;
    }
    if (ready || data.mcp) return;
    const controller = new AbortController();
    let pending = false;
    const check = async () => {
      if (pending || controller.signal.aborted) return;
      pending = true;
      const ok = await available(controller.signal);
      pending = false;
      if (!controller.signal.aborted && ok) setReady(true);
    };
    void check();
    window.addEventListener("online", check);
    window.addEventListener("focus", check);
    return () => {
      controller.abort();
      window.removeEventListener("online", check);
      window.removeEventListener("focus", check);
    };
  }, [local, ready, data.mcp]);
  const name = data.dots.find((d) => d.id === data.selected)?.name;
  if (!name || !data.voice) return null;
  return (
    <section className="grid min-w-0 gap-2" aria-label={tr("Manage Inf")}>
      <h3 className="ui-heading">{tr("Permissions")}</h3>
      <div className="ui-group">
        <div className="dots-permission">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h4 className="text-sm font-medium">{tr("Manage Inf")}</h4>
            <span
              className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
              role="status"
            >
              <span
                className={
                  grant
                    ? "size-1.5 rounded-full bg-[var(--positive,var(--brand))]"
                    : "size-1.5 rounded-full bg-muted-foreground/50"
                }
              />
              {grant ? tr("Orchestrator · Full access") : tr("Off")}
            </span>
          </div>
          <Button
            className="dots-permission-action"
            disabled={disabled}
            variant={grant ? "outline" : "default"}
            onClick={() => onChange(!grant)}
          >
            {grant ? tr("Revoke access") : tr("Allow full access")}
          </Button>
          <div className="dots-permission-copy">
            <p className="ui-hint">
              {grant
                ? tr(
                    "{name} can manage Inf on this computer, even after restarting. Disconnecting or changing Dots revokes access. Running tasks can continue.",
                    { name },
                  )
                : tr(
                    "Let {name} manage chats and tasks, read notes and launch agents without asking each time.",
                    { name },
                  )}
            </p>
            <p className="ui-hint">
              {tr(
                "Results go to ChatGPT. Agents can run commands, edit files outside the project and incur costs.",
              )}
            </p>
            {!remote && (
              <p className="ui-hint">
                {tr(
                  "During calls, Inf sends your finalized speech to this Dot’s text chat. It can transcribe the mic locally. Results appear as text only.",
                )}
              </p>
            )}
          </div>
        </div>
        {local && (ready || remote || link.step !== "idle") && (
          <div className="dots-permission">
            <h4 className="text-sm font-medium">{tr("ChatGPT via MCP")}</h4>
            <Button
              variant={remote ? "outline" : "default"}
              className="dots-permission-action"
              disabled={disabled || !bus.bound || link.step === "closing"}
              onClick={() => (remote ? void bus.disconnect() : bus.connect())}
            >
              {remote
                ? data.mcp || link.step === "linked" || link.step === "closing"
                  ? tr("Disconnect ChatGPT")
                  : tr("Cancel")
                : tr("Connect ChatGPT")}
            </Button>
            <div className="dots-permission-copy">
              <p role="status" className="ui-hint">
                {link.step === "linked"
                  ? tr(
                      "Connected. Inf does not post your speech in the text chat. ChatGPT decides when to use tools and speak the result.",
                    )
                  : link.step === "expired"
                    ? tr(
                        "Access expired. Disconnect and connect again to renew it.",
                      )
                    : link.step === "superseded"
                      ? tr("Another Inf window is handling this connection.")
                      : link.step === "closing"
                        ? tr("Disconnecting…")
                        : link.step === "connecting"
                          ? tr("Connecting…")
                          : link.step === "approve"
                            ? tr(
                                "In ChatGPT, open Plugins → Inf and select Connect. Confirm in the same browser within five minutes.",
                              )
                            : link.step === "offline"
                              ? tr(
                                  "MCP is offline. Check your connection. Voice calls still work.",
                                )
                              : link.step === "manual"
                                ? tr(
                                    "Add the following OAuth MCP server at chatgpt.com/plugins. Enter the private code on the Inf approval page only.",
                                  )
                                : tr(
                                    "Let ChatGPT use Inf tools in calls without posting your speech in the text chat.",
                                  )}
              </p>
              <p className="ui-hint">
                {tr(
                  "Other chats and Dots on this ChatGPT account can also control Inf while it’s open. Requests and results pass through the Inf server.",
                )}
              </p>
              {(link.step === "manual" || link.step === "approve") && (
                <>
                  {link.step === "manual" && (
                    <input
                      aria-label={tr("MCP server")}
                      className="w-full rounded-lg bg-background p-2 text-sm"
                      readOnly
                      value={resource}
                      onFocus={(e) => e.currentTarget.select()}
                    />
                  )}
                  <details>
                    <summary className="cursor-pointer text-sm">
                      {tr("Private connection code")}
                    </summary>
                    <p className="ui-hint">
                      {tr(
                        "Use this code only on relay.inf.codes if ChatGPT opened a different browser. Never send it in chat.",
                      )}
                    </p>
                    <input
                      aria-label={tr("Private connection code")}
                      autoComplete="off"
                      spellCheck={false}
                      className="mt-1 w-full rounded-lg bg-background p-2"
                      readOnly
                      value={link.key}
                      onFocus={(e) => e.currentTarget.select()}
                    />
                  </details>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
