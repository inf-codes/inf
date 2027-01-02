import sparkle from "@iconify-icons/ph/sparkle";
import close from "@iconify-icons/ph/x";
import { Button } from "@inf.codes/ui/components/button";
import { CircleCheck } from "@inf.codes/ui/components/icons";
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
  useI18n,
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
  const { state, selected } = useCore();
  if (!active) return null;
  const identity = state?.identity;
  return (
    <PreferencesForm
      key={JSON.stringify([identity?.networkId, identity?.nodeId, selected])}
    />
  );
}

function sameOptions(a: Preferences, b: Preferences) {
  return (
    a.enabled === b.enabled && a.titles === b.titles && a.limit === b.limit
  );
}

function PreferencesForm() {
  const { t: tr } = useI18n("ui");
  const { plugin, query, state, error: offline } = useCore();
  const settings = useArea("settings.pages/v1");
  const [stored, store] = useState<Preferences>();
  const [draft, setDraft] = useState<Preferences>();
  const values = draft ?? stored;
  const dirty = draft && stored && !sameOptions(draft, stored);
  const invalid =
    values &&
    (!Number.isInteger(values.limit) ||
      values.limit < 4000 ||
      values.limit > 120000);
  const [busy, working] = useState(false);
  const [readError, report] = useState("");
  const [saveError, fail] = useState("");
  const [savedRevision, confirm] = useState<number>();
  const saved = stored && stored.revision === savedRevision;
  const conflict = !busy && dirty && draft.revision !== stored.revision;
  const error = conflict
    ? "Settings changed on another device. Reload to discard your unsaved edits."
    : saveError || readError;
  const available = useAvailable();
  const schedule = useRef<(immediate?: boolean) => void>(undefined);
  useEffect(() => {
    if (!available) return;
    let current = true;
    let timer: number | undefined;
    let reading = false;
    let pending = false;
    async function read() {
      timer = undefined;
      if (document.hidden) return;
      reading = true;
      try {
        const next = await query<Preferences>("plugin.call", {
          plugin: provider,
          method: "assistSettings",
          params: {},
        });
        if (!current) return;
        // A slow read can race a successful save on this device.
        store((last) => (last && last.revision >= next.revision ? last : next));
        report("");
      } catch (reason) {
        if (current) report(errorMessage(reason));
      } finally {
        reading = false;
        if (current && pending) request();
      }
    }
    // Core emits plugin.changed for writes. Coalesce unrelated activity,
    // without delaying a refresh forever during a streaming reply.
    function request(immediate = false) {
      pending = reading;
      if (reading || (!immediate && timer !== undefined)) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(read, immediate ? 0 : 500);
    }
    schedule.current = request;
    const wake = () => request(true);
    wake();
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      current = false;
      schedule.current = undefined;
      window.clearTimeout(timer);
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [available, query, offline]);
  useEffect(() => schedule.current?.(), [state?.cursor]);
  useEffect(() => {
    if (draft && stored && sameOptions(draft, stored)) setDraft(undefined);
  }, [draft, stored]);
  function update(patch: Partial<Preferences>) {
    if (!values) return;
    setDraft({ ...values, ...patch });
    confirm(undefined);
  }
  async function save() {
    if (!values || busy || invalid || !dirty || conflict) return;
    working(true);
    fail("");
    try {
      const { enabled, titles, limit, revision } = values;
      const next = await plugin<Preferences>(provider, "configureAssist", {
        enabled,
        titles,
        limit,
        expectedRevision: revision,
      });
      store((last) => (last && last.revision > next.revision ? last : next));
      setDraft(undefined);
      confirm(next.revision);
      report("");
    } catch (reason) {
      fail(errorMessage(reason));
      schedule.current?.(true);
    } finally {
      working(false);
    }
  }
  if (!available)
    return (
      <div className="ui-group">
        <div className="ui-row">
          <div className="min-w-0 flex-1 basis-44">
            <p className="font-medium">{tr("Codex is unavailable")}</p>
            <p className="mt-0.5 text-(length:--text-ui) text-muted-foreground">
              {tr(
                "Enable and connect Codex in Providers to use chat suggestions.",
              )}
            </p>
          </div>
          {settings.canOpen("inf.providers/providers") && (
            <Button
              type="button"
              variant="outline"
              className="pointer-coarse:h-11"
              onClick={() => settings.open("inf.providers/providers")}
            >
              {tr("Open providers")}
            </Button>
          )}
        </div>
      </div>
    );
  return (
    <form
      className="flex min-w-0 flex-col gap-5 md:gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {values ? (
        <>
          <section>
            <h3 className="ui-heading mb-3">{tr("After a Codex reply")}</h3>
            <div className="ui-group">
              <Label
                htmlFor="assist-followup"
                className="ui-row cursor-pointer flex-nowrap gap-4 leading-5"
              >
                <span className="min-w-0">
                  {tr("Suggest a follow-up")}
                  <span
                    id="assist-followup-hint"
                    className="mt-0.5 block text-(length:--text-ui) leading-5 font-normal text-pretty text-muted-foreground"
                  >
                    <span className="pointer-coarse:hidden">
                      {tr("Press Tab or →")}
                    </span>
                    <span className="hidden pointer-coarse:inline">
                      {tr("Swipe right")}
                    </span>{" "}
                    {tr("to insert a draft. You decide when to send it.")}
                  </span>
                </span>
                <Switch
                  id="assist-followup"
                  aria-label={tr("Suggest a follow-up")}
                  aria-describedby="assist-followup-hint assist-cost"
                  disabled={busy}
                  checked={values.enabled}
                  onCheckedChange={(enabled) => update({ enabled })}
                />
              </Label>
              <Label
                htmlFor="assist-titles"
                className="ui-row cursor-pointer flex-nowrap gap-4 leading-5"
              >
                <span className="min-w-0">
                  {tr("Automatic titles")}
                  <span
                    id="assist-titles-hint"
                    className="mt-0.5 block text-(length:--text-ui) leading-5 font-normal text-pretty text-muted-foreground"
                  >
                    {tr("Name new chats in the language of the conversation.")}
                  </span>
                </span>
                <Switch
                  id="assist-titles"
                  aria-label={tr("Automatic titles")}
                  aria-describedby="assist-titles-hint assist-cost"
                  disabled={busy}
                  checked={values.titles}
                  onCheckedChange={(titles) => update({ titles })}
                />
              </Label>
            </div>
            <p
              id="assist-cost"
              className="ui-hint mt-2 text-(length:--text-ui)"
            >
              {tr(
                "Both options are off by default. Enabling either may add a billable request to the selected Codex model.",
              )}
            </p>
          </section>
          <section>
            <h3 className="ui-heading mb-3">{tr("Context and privacy")}</h3>
            <div className="ui-group">
              <div className="ui-row flex-nowrap gap-3">
                <div className="min-w-0">
                  <Label className="leading-5" htmlFor="assist-limit">
                    {tr("Context limit")}
                    <span className="sr-only"> {tr("in characters")}</span>
                  </Label>
                  <p
                    id="assist-range"
                    className={`mt-0.5 text-(length:--text-ui) leading-5 ${invalid ? "text-destructive" : "text-muted-foreground"}`}
                  >
                    {tr("4,000–120,000 characters")}
                  </p>
                </div>
                <Input
                  id="assist-limit"
                  className="w-24 shrink-0 text-right tabular-nums pointer-coarse:h-11 sm:w-28"
                  inputMode="numeric"
                  type="number"
                  aria-invalid={invalid}
                  aria-describedby="assist-range assist-privacy"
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
              </div>
            </div>
            <p
              id="assist-privacy"
              className="ui-hint mt-2 text-(length:--text-ui)"
            >
              {tr(
                "Codex receives text from up to 400 recent messages. Inf excludes drafts and files and masks common key formats. Other sensitive text may remain.",
              )}
            </p>
          </section>
          <div className="flex flex-wrap items-center justify-end gap-3">
            {saved && (
              <span
                role="status"
                className="flex items-center gap-1.5 text-(length:--text-ui) text-muted-foreground"
              >
                <CircleCheck aria-hidden="true" className="size-4 text-brand" />
                {tr("Saved")}
              </span>
            )}
            <Button
              className="settings-action pointer-coarse:h-11"
              type="submit"
              disabled={busy || invalid || conflict || !dirty}
            >
              {busy ? tr("Saving…") : tr("Save changes")}
            </Button>
          </div>
        </>
      ) : (
        !error && (
          <p className="ui-hint" role="status">
            {tr("Loading…")}
          </p>
        )
      )}
      {error && (
        <div className="ui-row">
          <p
            role="alert"
            className="min-w-0 flex-1 basis-44 wrap-anywhere text-sm text-danger"
          >
            {error}
          </p>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            className="pointer-coarse:h-11"
            onClick={() => {
              confirm(undefined);
              setDraft(undefined);
              fail("");
              report("");
              schedule.current?.(true);
            }}
          >
            {tr("Reload settings")}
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
  const { t: tr } = useI18n("ui");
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
        {tr("Suggestion:")} {text}
        {tr(". Insert with Tab or right arrow. Dismiss with Escape.")}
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
            <span className="hidden pointer-coarse:inline">
              {tr("Swipe →")}
            </span>
          </span>
        </button>
        <button
          type="button"
          className="pointer-events-auto grid size-8 place-items-center rounded-lg outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={tr("Dismiss suggestion")}
          title={tr("Dismiss suggestion (Esc)")}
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
    icon: sparkle,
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
