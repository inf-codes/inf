import type { Turn } from "@inf.codes/plugin-sdk/chat";
import {
  type MascotFace,
  Mascot as MascotIcon,
} from "@inf.codes/ui/components/mascot";
import { memo } from "react";

function expression(status?: Turn["status"]): MascotFace {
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

export const Mascot = memo(function Mascot({
  status,
  compact = false,
}: {
  status?: Turn["status"];
  compact?: boolean;
}) {
  return (
    <MascotIcon
      face={expression(status)}
      compact={compact}
      className={
        compact
          ? "pointer-events-none mr-1 h-[17px] shrink-0 text-highlight max-[375px]:hidden"
          : "absolute top-0 left-0 h-full"
      }
    />
  );
});
