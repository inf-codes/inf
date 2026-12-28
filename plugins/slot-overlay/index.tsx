import { useTranslation } from "@inf.codes/i18n";
import type { Plugin } from "@inf.codes/plugin-sdk";
import { Scan } from "@inf.codes/ui/components/icons";
import { useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { markers } from "../slot-catalog/model";
import { ActivityButton } from "../workbench/activity";
import { measure } from "./geometry";

function Highlights() {
  const [boxes, setBoxes] = useState<ReturnType<typeof measure>>([]);
  useLayoutEffect(() => {
    let frame = 0;
    const parents = new Set<Element>();
    function schedule() {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const current = new Set<Element>();
        for (const marker of markers()) {
          if (marker.parentElement) current.add(marker.parentElement);
        }
        for (const parent of parents) {
          if (!current.has(parent)) {
            resize.unobserve(parent);
            parents.delete(parent);
          }
        }
        for (const parent of current) {
          if (!parents.has(parent)) {
            resize.observe(parent);
            parents.add(parent);
          }
        }
        setBoxes(measure(window.innerWidth, window.innerHeight));
      });
    }
    const resize = new ResizeObserver(schedule);
    const mutations = new MutationObserver((changes) => {
      if (
        changes.some(
          ({ target }) =>
            !(
              target instanceof Element &&
              target.closest("[data-slot-highlights]")
            ),
        )
      )
        schedule();
    });
    mutations.observe(document.body, {
      childList: true,
      subtree: true,
      attributeFilter: [
        "hidden",
        "class",
        "style",
        "data-inf-slot",
        "data-state",
      ],
    });
    window.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);
    document.addEventListener("transitionend", schedule);
    schedule();
    return () => {
      mutations.disconnect();
      resize.disconnect();
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
      document.removeEventListener("transitionend", schedule);
      cancelAnimationFrame(frame);
    };
  }, []);

  return createPortal(
    <svg
      data-slot-highlights=""
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 size-full select-none font-mono"
      style={{ zIndex: boxes[0]?.inSheet ? 60 : 40 }}
    >
      {boxes.map(({ name, left, top, right, bottom, x, y, type }) => (
        <g
          key={name}
          fill="none"
          stroke={type === "public" ? "#16b8ae" : "#9784fc"}
          strokeWidth="1.5"
        >
          <rect
            x={left}
            y={top}
            width={Math.max(1, right - left)}
            height={Math.max(1, bottom - top)}
            rx="3"
          />
          <path d={`M${left} ${top}L${x + 4} ${y + 9}`} />
        </g>
      ))}
      {boxes.map(({ name, type, x, y, labelWidth }) => (
        <g key={name} transform={`translate(${x} ${y})`}>
          <rect
            width={labelWidth}
            height="18"
            rx="4"
            fill={type === "public" ? "#095b56" : "#514198"}
          />
          <text
            x="6"
            y="12.5"
            fontSize="11"
            fill="white"
            textLength={labelWidth - 12}
            lengthAdjust="spacingAndGlyphs"
          >
            {name}
          </text>
        </g>
      ))}
    </svg>,
    document.body,
  );
}

function Overlay() {
  const { t } = useTranslation("slot-overlay");
  const [visible, setVisible] = useState(true);
  return (
    <>
      <ActivityButton
        icon={Scan}
        label={t("title")}
        active={visible}
        onClick={() => setVisible(!visible)}
      />
      {visible && <Highlights />}
    </>
  );
}

export default {
  id: "slot-overlay",
  slot: "activityBar",
  optional: true,
  inspectSlots: true,
  Component: Overlay,
} satisfies Plugin;
