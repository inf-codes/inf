import close from "@iconify-icons/ph/x";
import { Button } from "@inf.codes/ui/components/button";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import { Switch } from "@inf.codes/ui/components/switch";
import {
  defineView,
  errorMessage,
  Icon,
  type PageProps,
  type Turn,
  useArea,
  useCore,
} from "@inf.codes/ui-runtime";
import {
  type ButtonHTMLAttributes,
  type PointerEvent,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

const provider = "inf.provider-codex";
function useAvailable() {
  const { state } = useCore();
  return state?.plugins.some(
    (item) =>
      item.id === provider &&
      item.enabled !== false &&
      item.configured !== false,
  );
}
type Preferences = {
  enabled: boolean;
  titles: boolean;
  limit: number;
  revision: number;
};
type Result = {
  status: "off" | "pending" | "ready" | "failed";
  suggestion: string;
};

function PreferencesPage({ active }: PageProps) {
  const { plugin, query } = useCore();
  const [values, set] = useState<Preferences>();
  const [version, refresh] = useState(0);
  const [busy, working] = useState(false);
  const [error, fail] = useState("");
  const [saved, confirm] = useState(false);
  const available = useAvailable();
  useEffect(() => {
    if (!active || !available) return;
    let current = true;
    fail("");
    query<Preferences>("plugin.call", {
      plugin: provider,
      method: "assistSettings",
      params: {},
    }).then(
      (result) => {
        if (current) set(result);
      },
      (reason) => {
        if (current) fail(errorMessage(reason));
      },
    );
    return () => {
      current = false;
    };
  }, [active, available, query, version]);
  function update(patch: Partial<Preferences>) {
    if (!values) return;
    set({ ...values, ...patch });
    confirm(false);
  }
  async function save() {
    if (!values || busy) return;
    working(true);
    fail("");
    try {
      const { enabled, titles, limit, revision } = values;
      set(
        await plugin<Preferences>(provider, "configureAssist", {
          enabled,
          titles,
          limit,
          expectedRevision: revision,
        }),
      );
      confirm(true);
    } catch (reason) {
      fail(errorMessage(reason));
    } finally {
      working(false);
    }
  }
  if (!available)
    return (
      <p className="text-sm text-muted-foreground">
        Connect and enable Codex in Providers to use chat suggestions.
      </p>
    );
  return (
    <form
      className="flex max-w-xl flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <p className="text-sm leading-5 text-muted-foreground">
        Enabling either option can make an additional billable request to the
        selected Codex model after a reply. Both are off by default.
      </p>
      {values ? (
        <>
          <div className="flex items-center justify-between gap-5">
            <div className="space-y-1.5">
              <Label htmlFor="assist-followup">Suggest a follow-up</Label>
              <p className="text-sm text-muted-foreground">
                Press Tab or the right arrow to insert a suggestion into an
                empty draft. You decide when to send it.
              </p>
            </div>
            <Switch
              id="assist-followup"
              aria-label="Suggest a follow-up"
              disabled={busy}
              checked={values.enabled}
              onCheckedChange={(enabled) => update({ enabled })}
            />
          </div>
          <div className="flex items-center justify-between gap-5 border-t border-border pt-5">
            <div className="space-y-1.5">
              <Label htmlFor="assist-titles">Automatic titles</Label>
              <p className="text-sm text-muted-foreground">
                Ask Codex for a short title in the language of the conversation.
              </p>
            </div>
            <Switch
              id="assist-titles"
              aria-label="Automatic titles"
              disabled={busy}
              checked={values.titles}
              onCheckedChange={(titles) => update({ titles })}
            />
          </div>
          <div className="space-y-2 border-t border-border pt-5">
            <Label htmlFor="assist-limit">Context limit in characters</Label>
            <Input
              id="assist-limit"
              className="max-w-40"
              type="number"
              disabled={busy}
              min={4000}
              max={120000}
              step={1}
              required
              value={values.limit || ""}
              onChange={(event) =>
                update({ limit: Number(event.target.value) })
              }
            />
            <p className="text-sm leading-5 text-muted-foreground">
              Choose 4,000–120,000 characters from up to 400 recent messages.
              Drafts and files are excluded. Common key formats are masked, but
              sensitive text may remain.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <Button type="submit" disabled={busy}>
              Save changes
            </Button>
            {saved && (
              <span role="status" className="text-sm text-brand">
                Saved
              </span>
            )}
          </div>
        </>
      ) : (
        !error && <p className="text-sm text-muted-foreground">Loading…</p>
      )}
      {error && (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="wrap-anywhere text-sm text-danger">
            {error}
          </p>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              confirm(false);
              refresh((v) => v + 1);
            }}
          >
            Reload settings
          </Button>
        </div>
      )}
    </form>
  );
}

interface Context {
  chatId: string;
  last?: Turn;
  providerId: string;
  empty: boolean;
  input: RefObject<HTMLTextAreaElement | null>;
  accept(text: string): void;
}

function visible(input: Context["input"]) {
  const field = input.current;
  return (
    !!field &&
    document.visibilityState === "visible" &&
    !field.value &&
    !field.disabled &&
    field.getClientRects().length > 0 &&
    !field.closest("[hidden],[inert]")
  );
}

const dismissedKeys = new Set<string>();
function Suggestion({
  chatId,
  turnId,
  empty,
  input,
  accept,
}: Context & { turnId: string }) {
  const { query, state } = useCore();
  const page = useArea("workbench.pages/v1");
  const description = useId();
  const [shown, show] = useState(false);
  const [text, display] = useState("");

  const identity = JSON.stringify([state?.identity.nodeId, chatId, turnId]);
  const [dismissed, markDismissed] = useState(() =>
    dismissedKeys.has(identity),
  );
  function dismiss() {
    cancel();
    markDismissed(true);
    dismissedKeys.add(identity);
    const oldest = dismissedKeys.keys().next().value;
    if (dismissedKeys.size > 200 && oldest) dismissedKeys.delete(oldest);
  }
  const settled = useRef<{ revision: number; text: string }>(undefined);
  const cursor = state?.cursor;
  const available = useAvailable();
  const eligible = available && empty && !dismissed && !page.activeId;
  useEffect(() => {
    const field = input.current;
    if (!eligible || !field) {
      show(false);
      return;
    }
    const update = () => show(visible(input));
    document.addEventListener("visibilitychange", update);
    const observer = new IntersectionObserver((entries) =>
      show(entries[0].isIntersecting && visible(input)),
    );
    observer.observe(field);
    return () => {
      document.removeEventListener("visibilitychange", update);
      observer.disconnect();
    };
  }, [input, eligible]);

  useEffect(() => {
    if (!eligible || !shown || cursor === undefined) {
      display("");
      return;
    }
    let current = true;
    async function read() {
      if (!visible(input)) return;
      try {
        const prefs = await query<Preferences>("plugin.call", {
          plugin: provider,
          method: "assistSettings",
          params: {},
        });
        if (!current || !visible(input)) return;
        if (!prefs.enabled && !prefs.titles) {
          display("");
          return;
        }
        if (settled.current?.revision === prefs.revision) {
          display(settled.current.text);
          return;
        }
        display("");
        const result = await query<Result>("plugin.call", {
          plugin: provider,
          method: "assist",
          params: { turnId },
        });
        if (!current || result.status === "pending") return;
        const suggestion =
          prefs.enabled && result.status === "ready"
            ? result.suggestion.trim()
            : "";
        settled.current = { revision: prefs.revision, text: suggestion };
        display(suggestion);
      } catch {
        // Suggestions are optional. Never interfere with typing or sending.
        if (current) display("");
      }
    }
    const timer = setTimeout(read, 150);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [eligible, shown, cursor, input, query, turnId]);

  const gesture = useRef<{
    id: number;
    x: number;
    y: number;
    time: number;
    // Only a gesture that began on the insert button can count as a tap.
    tap?: boolean;
  } | null>(null);

  function cancel() {
    gesture.current = null;
  }

  useLayoutEffect(() => cancel, [text, eligible, shown]);
  function canInsert(input: HTMLTextAreaElement) {
    return (
      text &&
      eligible &&
      shown &&
      !input.value &&
      !input.readOnly &&
      !input.disabled &&
      input.selectionStart === input.selectionEnd &&
      window.getSelection()?.isCollapsed !== false
    );
  }

  function track(id: number, x: number, y: number, time: number) {
    const start = gesture.current;
    if (
      !start ||
      start.id !== id ||
      time - start.time > 1000 ||
      Math.abs(y - start.y) > 24 ||
      x < start.x - 8
    ) {
      cancel();
      return false;
    }
    // A native click can still follow a short drag or a return to the start.
    if (start.tap && Math.hypot(x - start.x, y - start.y) > 6)
      start.tap = false;
    return x - start.x >= 48;
  }

  function trackEditor(event: TouchEvent) {
    const finger = event.changedTouches[0];
    if (
      !finger ||
      event.touches.length > 1 ||
      !input.current ||
      !canInsert(input.current)
    ) {
      cancel();
      return false;
    }
    return track(
      finger.identifier,
      finger.clientX,
      finger.clientY,
      event.timeStamp,
    );
  }

  function trackButton(event: PointerEvent<HTMLButtonElement>) {
    return (
      gesture.current?.tap !== undefined &&
      track(event.pointerId, event.clientX, event.clientY, event.timeStamp)
    );
  }

  function insert() {
    cancel();
    if (!document.hasFocus() || !input.current || !canInsert(input.current))
      return;
    if (!text || !eligible || !shown || !visible(input)) return;
    dismiss();
    accept(text);
  }

  useEffect(() => {
    const field = input.current;
    if (!field || !text || !shown || !eligible) return;
    function keyboard(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.shiftKey ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        !visible(input) ||
        !input.current ||
        !canInsert(input.current) ||
        document.querySelector(
          '[role="dialog"], [role="menu"], [role="listbox"]',
        )
      )
        return;
      if (event.key === "Escape") dismiss();
      else if (event.key === "Tab" || event.key === "ArrowRight") insert();
      else return;
      event.preventDefault();
      event.stopPropagation();
    }

    function begin(event: TouchEvent) {
      cancel();
      const finger = event.touches[0];
      if (
        !finger ||
        event.touches.length !== 1 ||
        event.defaultPrevented ||
        finger.clientX < 24 ||
        finger.clientX > window.innerWidth - 24 ||
        !input.current ||
        !canInsert(input.current)
      )
        return;
      gesture.current = {
        id: finger.identifier,
        x: finger.clientX,
        y: finger.clientY,
        time: event.timeStamp,
      };
    }
    function swipe(event: TouchEvent) {
      if (
        trackEditor(event) &&
        !event.touches.length &&
        !event.defaultPrevented &&
        !document.querySelector(
          '[role="dialog"], [role="menu"], [role="listbox"]',
        )
      )
        insert();
      cancel();
    }
    const extra = (event: TouchEvent) => {
      if (event.touches.length > 1) cancel();
    };
    window.addEventListener("touchstart", extra, { passive: true });
    window.addEventListener("blur", cancel);
    field.addEventListener("touchmove", trackEditor, { passive: true });
    field.addEventListener("blur", cancel);
    field.addEventListener("contextmenu", cancel);
    field.addEventListener("dragstart", cancel);
    field.addEventListener("beforeinput", cancel);
    field.setAttribute("aria-describedby", description);
    field.setAttribute("aria-keyshortcuts", "Tab ArrowRight Escape");
    field.addEventListener("keydown", keyboard);
    field.addEventListener("touchstart", begin, { passive: true });
    field.addEventListener("touchend", swipe);
    field.addEventListener("touchcancel", cancel);
    return () => {
      window.removeEventListener("touchstart", extra);
      window.removeEventListener("blur", cancel);
      field.removeEventListener("touchmove", trackEditor);
      field.removeEventListener("blur", cancel);
      field.removeEventListener("contextmenu", cancel);
      field.removeEventListener("dragstart", cancel);
      field.removeEventListener("beforeinput", cancel);
      field.removeAttribute("aria-describedby");
      field.removeAttribute("aria-keyshortcuts");
      field.removeEventListener("keydown", keyboard);
      field.removeEventListener("touchstart", begin);
      field.removeEventListener("touchend", swipe);
      field.removeEventListener("touchcancel", cancel);
    };
  });
  if (!text || !shown || !eligible) return null;
  const press: ButtonHTMLAttributes<HTMLButtonElement> = {
    onPointerDown(event) {
      cancel();
      if (!event.isPrimary || event.button !== 0) return;
      // Keep the text cursor and mobile keyboard in place.
      event.preventDefault();
      gesture.current = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        time: event.timeStamp,
        tap: true,
      };
    },
    onPointerMove: trackButton,
    onPointerUp(event) {
      if (trackButton(event) && event.pointerType === "touch") insert();
    },
    onPointerCancel: cancel,
    onContextMenu: cancel,
    onClick(event) {
      // Keyboard and assistive activation have no preceding pointer press.
      const intentional = event.detail === 0 || gesture.current?.tap;
      cancel();
      if (intentional) insert();
    },
  };
  return (
    <div
      data-composer-prediction=""
      className="pointer-events-none absolute inset-x-0 top-0 flex min-w-0 items-center gap-2 pl-2 text-muted-foreground select-none"
    >
      <span className="sr-only" role="status" id={description}>
        Suggestion: {text}. Insert with Tab or right arrow. Dismiss with Escape.
      </span>
      <span
        aria-hidden="true"
        dir="auto"
        className="min-w-0 truncate text-(length:--text-message) leading-6 text-foreground/60"
      >
        {text}
      </span>
      <div className="flex h-9 shrink-0 items-center gap-0.5">
        <button
          type="button"
          title={text}
          aria-label={`Insert suggestion: ${text}`}
          {...press}
          className="pointer-events-auto flex h-9 touch-pan-y touch-pinch-zoom items-center rounded-md outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="rounded border border-foreground/15 px-1.5 text-xs leading-5 whitespace-nowrap">
            <span className="pointer-coarse:hidden">Tab / →</span>
            <span className="hidden pointer-coarse:inline">Swipe →</span>
          </span>
        </button>
        <button
          type="button"
          className="pointer-events-auto grid size-8 place-items-center rounded-lg outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          aria-label="Dismiss suggestion"
          title="Dismiss suggestion (Esc)"
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => dismiss()}
        >
          <Icon glyph={close} size={14} />
        </button>
      </div>
    </div>
  );
}

export default defineView((ui) => {
  const area = "settings.pages/v1";
  const page = ui.pages.register({
    area,
    id: "preferences",
    render: PreferencesPage,
  });
  ui.navigation.add(area, {
    id: "preferences",
    page,
    label: "Chat suggestions",
    order: 45,
  });
  ui.slots.add("composer.suggestion/v1", (context: Context) => {
    const { last, providerId, chatId } = context;
    if (
      !last ||
      last.chatId !== chatId ||
      last.status !== "completed" ||
      last.providerId !== provider ||
      providerId !== provider
    )
      return null;
    return <Suggestion key={last.id} {...context} turnId={last.id} />;
  });
});
