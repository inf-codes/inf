// Chrome runs this self-contained function in the isolated world of the
// consenting document. No page script, selector or URL comes from the model.
export function performAction({
  tool,
  parameter,
  control,
  documentKey,
  expected,
}) {
  if (document.visibilityState !== "visible") return { ok: false };
  const visible = (el) => {
    const rect = el.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const hit = document.elementFromPoint(x, y);
    return (
      rect.width >= 4 &&
      rect.height >= 4 &&
      el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
      !el.closest(
        "[hidden], [inert], [aria-hidden=true], [aria-disabled=true], dialog, [role=dialog], [role=alertdialog], [aria-modal=true], [contenteditable]",
      ) &&
      hit &&
      (hit === el || el.contains(hit))
    );
  };
  // biome-ignore lint/performance/useDomNodeTextContent: Only rendered text may be shared.
  const rendered = (el) => el?.innerText;
  // Form controls can be associated via the form attribute outside the form.
  const protectedForms = new Set(
    Array.from(
      document.querySelectorAll(
        'input[type="password"], input[autocomplete~="one-time-code" i], input[autocomplete~="cc-number" i]',
      ),
      (field) => field.form,
    ).filter(Boolean),
  );
  const describe = (el) => {
    if (!el.isConnected || el.matches(":disabled") || !visible(el)) return;
    if (protectedForms.has(el.form) || protectedForms.has(el.closest("form")))
      return;
    const button = el instanceof HTMLButtonElement;
    if (button) {
      if (el.type !== "button" && el.form) return;
      if (el.closest("a")) return;
    } else if (
      !(el instanceof HTMLInputElement) ||
      !["text", "search"].includes(el.type) ||
      el.readOnly ||
      el.value !== "" ||
      (el.autocomplete && el.autocomplete !== "off")
    )
      return;
    const label = (
      el.getAttribute("aria-label") ||
      (button ? rendered(el) : rendered(el.labels?.[0]) || el.placeholder) ||
      ""
    ).trim();
    if (!label || label.length > 120 || /[\r\n]/.test(label)) return;
    return { role: button ? "button" : "textbox", label };
  };

  const last = globalThis.infSharedControls;
  globalThis.infSharedControls = undefined;
  if (tool === "tabRead") {
    const controls = [];
    const elements = [];
    for (const el of Array.from(
      document.querySelectorAll("button,input"),
    ).slice(0, 400)) {
      const row = describe(el);
      if (!row) continue;
      controls.push(row);
      elements.push(new WeakRef(el));
      if (controls.length >= 80) break;
    }
    globalThis.infSharedControls = { documentKey, elements };
    return { ok: true, controls };
  }
  if (tool === "tabScroll" && ["up", "down"].includes(parameter)) {
    window.scrollBy({
      top: (parameter === "up" ? -1 : 1) * Math.min(innerHeight * 0.7, 600),
      behavior: "instant",
    });
    return { ok: true };
  }
  if (last?.documentKey !== documentKey) return { ok: false };
  const el = last.elements[control]?.deref();
  const current = el && describe(el);
  if (
    !current ||
    expected?.role !== current.role ||
    expected.label !== current.label
  )
    return { ok: false };
  if (tool === "tabClick" && current.role === "button") {
    el.click();
  } else if (
    tool === "tabFill" &&
    current.role === "textbox" &&
    typeof parameter === "string" &&
    Array.from(parameter).length <= 500 &&
    !/[\r\n]/.test(parameter)
  ) {
    el.value = parameter;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  } else {
    return { ok: false };
  }
  return { ok: true };
}
