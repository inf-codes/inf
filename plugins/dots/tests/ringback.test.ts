import { expect, test } from "bun:test";
import { ringback } from "../ringback";

// No real AudioContext, microphone or system output in these tests.
function fakePage(state = "running") {
  const events: string[] = [];
  const gain = {
    gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {} },
    connect() {},
    disconnect() {
      events.push("speaker disconnected");
    },
  };
  const tone = {
    frequency: { value: 0 },
    connect() {
      return gain;
    },
    disconnect() {
      events.push("oscillator disconnected");
    },
    start() {
      events.push("start");
    },
    stop(at: number) {
      events.push(`end at ${at}`);
    },
    onended: undefined as (() => void) | undefined,
  };
  class Context {
    currentTime = 0;
    state = state;
    onstatechange?: () => void;
    constructor() {
      current = this;
    }
    createOscillator() {
      return tone;
    }
    createGain() {
      return gain;
    }
    async close() {
      events.push("closed");
    }
  }
  let current: Context | undefined;
  const view = Object.assign(new EventTarget(), { AudioContext: Context });
  const doc = Object.assign(new EventTarget(), {
    defaultView: view,
    hidden: false,
    hasFocus: (): boolean => true,
  });
  return {
    events,
    view,
    doc,
    tone,
    context: () => current,
    start: () => ringback(doc as unknown as Document),
  };
}

test("unfocused, hidden and suspended pages never queue a dialing tone", () => {
  const page = fakePage();
  page.doc.hasFocus = () => false;
  page.start();
  page.doc.hasFocus = () => true;
  page.doc.hidden = true;
  page.start();
  expect(page.context()).toBeUndefined();
  const suspended = fakePage("suspended");
  suspended.start();
  suspended.view.dispatchEvent(new Event("focus"));
  expect(suspended.events).toEqual(["closed"]);
});

test("ringback disconnects once on answer, hangup, blur, hide, suspension or timeout and cannot resume", () => {
  for (const reason of ["answer", "blur", "hidden", "suspended", "timeout"]) {
    const page = fakePage();
    const stop = page.start();
    expect(page.events).toEqual(["start", "end at 10"]);
    if (reason === "blur") page.view.dispatchEvent(new Event("blur"));
    if (reason === "hidden")
      page.doc.dispatchEvent(new Event("visibilitychange"));
    if (reason === "answer") stop?.();
    if (reason === "timeout") page.tone.onended?.();
    if (reason === "suspended") {
      const current = page.context();
      if (!current) throw Error("No simulated output");
      current.state = reason;
      current.onstatechange?.();
    }
    expect(page.events.at(-1)).toBe("closed");
    stop?.();
    page.tone.onended?.();
    page.view.dispatchEvent(new Event("focus"));
    expect(page.events).toEqual([
      "start",
      "end at 10",
      "speaker disconnected",
      "oscillator disconnected",
      "closed",
    ]);
  }
});
