import type { Turn } from "@inf.codes/plugin-sdk/chat";
import { memo, useEffect, useRef } from "react";

function expression(status?: Turn["status"]) {
  switch (status) {
    case "running":
      return "coding";
    case "queued":
    case "waiting":
      return "waiting";
    case "completed":
      return "done";
    case "interrupted":
    case "failed":
      return "error";
    default:
      return "idle";
  }
}

// Coordinates match the 272 × 144 mark in inf-pixel-horizontal.svg.
const pupil = "M56 44H88V62H106V88H88V104H56V88H38V62H56Z";
const check =
  "M32 74H52V84H62V74H72V64H82V54H92V44H112V64H102V74H92V84H82V94H72V104H52V94H42V84H32Z";
const cross =
  "M37 39H57V49H67V59H77V49H87V39H107V59H97V69H87V79H97V89H107V109H87V99H77V89H67V99H57V109H37V89H47V79H57V69H47V59H37Z";
const smile =
  "M37 90V70H47V60H57V50H87V60H97V70H107V90H87V80H77V70H67V80H57V90Z";

function Pair({ path }: { path: string }) {
  return (
    <>
      <path d={path} />
      <path d={path} transform="translate(128 0)" />
    </>
  );
}

function Eyes({ face }: { face: ReturnType<typeof expression> }) {
  switch (face) {
    case "coding":
      return (
        <>
          <path d="M42 39H72V49H82V59H92V69H102V79H92V89H82V99H72V109H42V99H52V89H62V79H72V69H62V59H52V49H42Z" />
          <path className="inf-cursor" d="M172 86H228V102H172Z" />
          <path
            className="inf-lines"
            d="M162 42H238V58H162ZM178 66H238V82H178ZM162 90H214V106H162Z"
          />
        </>
      );
    case "waiting":
      return (
        <>
          <path d={pupil} />
          <path
            className="inf-question"
            d="M170 44H180V32H220V44H230V80H210V92H190V80H200V68H210V44H190V56H170ZM190 104H210V116H190Z"
          />
        </>
      );
    case "error":
      return <Pair path={cross} />;
    case "done":
      return <Pair path={check} />;
    default:
      return <Pair path={pupil} />;
  }
}

export const Mascot = memo(function Mascot({
  status,
  compact = false,
}: {
  status?: Turn["status"];
  compact?: boolean;
}) {
  const ref = useRef<SVGSVGElement>(null);
  const face = expression(status);

  useEffect(() => {
    const mark = ref.current;
    if (!mark) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let mouseX = 0;
    let mouseY = 0;

    const reset = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      mark.style.removeProperty("--gaze");
    };

    const follow = (event: PointerEvent) => {
      if (motion.matches || event.pointerType !== "mouse") return;
      mouseX = event.clientX;
      mouseY = event.clientY;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const { x, y, width, height } = mark.getBoundingClientRect();
        if (!width || !height) return;
        const dx = mouseX - x - width / 2;
        const dy = mouseY - y - height / 2;
        const distance = Math.max(100, Math.hypot(dx, dy));
        const left = Math.round((dx / distance) * (compact ? 12 : 20));
        const top = Math.round((dy / distance) * (compact ? 8 : 16));
        mark.style.setProperty("--gaze", `translate(${left}px, ${top}px)`);
      });
    };

    window.addEventListener("pointermove", follow);
    document.documentElement.addEventListener("pointerleave", reset);
    window.addEventListener("blur", reset);
    motion.addEventListener("change", reset);
    return () => {
      reset();
      window.removeEventListener("pointermove", follow);
      document.documentElement.removeEventListener("pointerleave", reset);
      window.removeEventListener("blur", reset);
      motion.removeEventListener("change", reset);
    };
  }, [compact]);

  return (
    <svg
      ref={ref}
      aria-hidden="true"
      data-mascot={face}
      className={
        compact
          ? "pointer-events-none mr-1 h-[18px] shrink-0"
          : "absolute top-0 left-0 h-full"
      }
      viewBox="0 0 272 144"
      fill="currentColor"
    >
      <path d="M44 0H96V18H114V36H130V50H142V36H158V18H176V0H228V18H248V36H272V104H252V124H232V144H168V124H150V104H122V124H104V144H40V124H20V104H0V36H24V18H44Z" />
      <g
        className="inf-gaze"
        fill={compact ? "var(--frame)" : "var(--surface)"}
      >
        <g className="inf-eyes">
          <Eyes face={face} />
        </g>
        {(face === "idle" || face === "done") && (
          <g className="inf-smile">
            <Pair path={smile} />
          </g>
        )}
      </g>
    </svg>
  );
});
