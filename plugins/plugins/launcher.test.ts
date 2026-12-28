import { expect, mock, test } from "bun:test";
import { listen } from "./launcher";

function windowStub() {
  let timer: (() => void) | undefined;
  const target = Object.assign(new EventTarget(), {
    closest: mock((_selector: string) => false),
    clearTimeout: () => {
      timer = undefined;
    },
    setTimeout: (callback: () => void, delay: number) => {
      expect(delay).toBe(600);
      timer = callback;
      return 1;
    },
  });
  const launch = mock((_gesture: string) => {});
  const dispose = listen(target as unknown as Window, launch);
  function emit(type: string, values = {}) {
    const event = Object.assign(new Event(type, { cancelable: true }), values);
    target.dispatchEvent(event);
    return event;
  }
  function touch() {
    emit("pointerdown", {
      isPrimary: true,
      pointerType: "touch",
      pointerId: 1,
      button: 0,
      clientX: 50,
      clientY: 50,
    });
  }
  return { emit, touch, launch, dispose, fire: () => timer?.(), target };
}

test("keyboard shortcuts work on both platforms without intercepting text composition", () => {
  const { emit, launch, dispose } = windowStub();
  const keys = { code: "KeyP", shiftKey: true };
  expect(emit("keydown", { ...keys, ctrlKey: true }).defaultPrevented).toBe(
    true,
  );
  expect(emit("keydown", { ...keys, metaKey: true }).defaultPrevented).toBe(
    true,
  );
  emit("keydown", { ...keys, ctrlKey: true, isComposing: true });
  emit("keydown", { ...keys, ctrlKey: true, repeat: true });
  emit("keydown", { ...keys, ctrlKey: true, shiftKey: false });
  emit("keydown", { ...keys, altKey: true });
  dispose();
  emit("keydown", { ...keys, ctrlKey: true });
  expect(launch.mock.calls).toEqual([["keyboard"], ["keyboard"]]);
});

test("touch jitter within 10 px still opens the store on a long press", () => {
  const { emit, touch, launch, dispose, fire } = windowStub();
  touch();
  emit("pointermove", { pointerId: 1, clientX: 56, clientY: 58 });
  expect(emit("contextmenu").defaultPrevented).toBe(true);
  expect(launch).not.toHaveBeenCalled();
  fire();
  expect(launch.mock.calls).toEqual([["press"]]);
  dispose();
});

test("holding a message or selectable text preserves the native selection menu", () => {
  const { touch, fire, target, emit, launch, dispose } = windowStub();
  target.closest.mockImplementation((selector) => selector.includes("article"));
  touch();
  fire();
  target.closest.mockReturnValue(false);
  Object.assign(target, {
    childNodes: [{ nodeType: 3, textContent: "Details" }],
  });
  touch();
  fire();
  expect(emit("contextmenu").defaultPrevented).toBe(false);
  expect(launch).not.toHaveBeenCalled();
  dispose();
});

test("dragging, scrolling, releasing, losing focus or tapping controls cancels a long press", () => {
  const { emit, touch, launch, dispose, fire, target } = windowStub();
  for (const type of ["scroll", "pointerup", "pointercancel", "blur"]) {
    touch();
    emit(type);
    fire();
  }
  touch();
  emit("pointermove", { pointerId: 1, clientX: 61, clientY: 50 });
  fire();
  target.closest.mockReturnValueOnce(true);
  touch();
  fire();
  touch();
  dispose();
  fire();
  expect(launch).not.toHaveBeenCalled();
});
