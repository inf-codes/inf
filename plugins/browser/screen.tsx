import { useTranslation } from "@inf.codes/i18n";
import type { Json } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  CornerDownLeft,
  Delete,
  SendHorizontal,
} from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";

type Send = (event: Json) => void;

export function Screen({
  canvas,
  width,
  height,
  send,
}: {
  canvas: RefObject<HTMLCanvasElement | null>;
  width: number;
  height: number;
  send: Send;
}) {
  const { t } = useTranslation("browser");
  const drag = useRef<{
    id: number;
    x: number;
    y: number;
    moved: boolean;
  } | null>(null);
  const surface = useRef<HTMLButtonElement>(null);
  const scroll = useRef({ x: 0, y: 0, dx: 0, dy: 0 });
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  function point(clientX: number, clientY: number) {
    const rect = surface.current?.getBoundingClientRect();
    if (!rect) throw Error("Missing browser surface");
    const clamp = (v: number) => Math.min(1, Math.max(0, v));
    return {
      x: clamp((clientX - rect.left) / rect.width),
      y: clamp((clientY - rect.top) / rect.height),
    };
  }

  function wheel(x: number, y: number, dx: number, dy: number) {
    const delta = scroll.current;
    Object.assign(delta, point(x, y));
    if (!surface.current) return;
    const scale = width / surface.current.clientWidth;
    const clamp = (v: number) => Math.min(4096, Math.max(-4096, v));
    delta.dx = clamp(delta.dx + dx * scale);
    delta.dy = clamp(delta.dy + dy * scale);
    if (timer.current !== undefined) return;
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      send({ type: "scroll", ...delta });
      delta.dx = delta.dy = 0;
    }, 16);
  }

  return (
    <button
      ref={surface}
      type="button"
      aria-label={t("screen")}
      className="relative max-h-full max-w-full touch-none cursor-default select-none focus-visible:outline-2 focus-visible:outline-ring"
      style={{
        aspectRatio: `${width} / ${height}`,
        width: `min(100%, ${(100 * width) / height}cqh)`,
      }}
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.focus({ preventScroll: true });
        drag.current = {
          id: e.pointerId,
          x: e.clientX,
          y: e.clientY,
          moved: false,
        };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || d.id !== e.pointerId) return;
        const dx = d.x - e.clientX,
          dy = d.y - e.clientY;
        if (!d.moved && Math.hypot(dx, dy) < 5) return;
        d.moved = true;
        wheel(d.x, d.y, dx, dy);
        d.x = e.clientX;
        d.y = e.clientY;
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        if (!d || d.id !== e.pointerId) return;
        drag.current = null;
        if (!d.moved) send({ type: "click", ...point(d.x, d.y) });
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
      onWheel={(e) => {
        const unit =
          e.deltaMode === 1
            ? 16
            : e.deltaMode === 2
              ? e.currentTarget.clientHeight
              : 1;
        wheel(e.clientX, e.clientY, e.deltaX * unit, e.deltaY * unit);
      }}
      onKeyDown={(e) => {
        if (
          e.nativeEvent.isComposing ||
          e.ctrlKey ||
          e.metaKey ||
          e.altKey ||
          e.key === "Tab"
        )
          return;
        if (
          [
            "Backspace",
            "Enter",
            "Escape",
            "Home",
            "End",
            "ArrowLeft",
            "ArrowRight",
            "ArrowUp",
            "ArrowDown",
            "Delete",
            " ",
          ].includes(e.key)
        ) {
          e.preventDefault();
          send({ type: "key", key: e.key });
        } else if (Array.from(e.key).length === 1) {
          e.preventDefault();
          send({ type: "text", text: e.key });
        }
      }}
    >
      <canvas
        ref={canvas}
        className="pointer-events-none absolute inset-0 size-full"
      />
    </button>
  );
}

export function Keyboard({ send }: { send: Send }) {
  const { t } = useTranslation("browser");
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
  }, []);
  return (
    <form
      className="flex items-center gap-1 border-t p-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        const field = input.current;
        if (!field) return;
        if (field.value) send({ type: "text", text: field.value });
        else send({ type: "key", key: "Enter" });
        field.value = "";
        field.focus();
      }}
    >
      <Input
        ref={input}
        aria-label={t("text")}
        placeholder={t("text")}
        autoComplete="off"
        autoCapitalize="off"
        maxLength={2048}
      />
      <Button size="icon" variant="ghost" type="submit" aria-label={t("send")}>
        <SendHorizontal />
      </Button>
      <Button
        size="icon"
        variant="ghost"
        type="button"
        onClick={() => send({ type: "key", key: "Tab" })}
      >
        Tab
      </Button>
      <Button
        size="icon"
        variant="ghost"
        type="button"
        aria-label="Backspace"
        onClick={() => send({ type: "key", key: "Backspace" })}
      >
        <Delete />
      </Button>
      <Button
        size="icon"
        variant="ghost"
        type="button"
        aria-label="Enter"
        onClick={() => send({ type: "key", key: "Enter" })}
      >
        <CornerDownLeft />
      </Button>
    </form>
  );
}
