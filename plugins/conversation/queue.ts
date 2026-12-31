import type {
  QueuePolicyDecision,
  QueuePolicyInput,
} from "@inf.codes/plugin-sdk/server";

const maxPending = 12;

/** Core supplies a serialized snapshot and enforces the claim independently. */
export function schedule(input: QueuePolicyInput): QueuePolicyDecision {
  switch (input.event) {
    case "submit": {
      const busy = input.active || input.unpaused > 0;
      if (busy && !input.enqueue) return { action: "busy" };
      // An explicit new turn can recover a paused chat, but must not
      // overtake already eligible work on this node.
      if (!busy && !input.ready && input.capacity) return { action: "start" };
      return { action: input.pending >= maxPending ? "full" : "enqueue" };
    }
    case "select":
      return { id: input.candidates[0]?.id ?? null };
    case "settled":
      return { action: input.status === "completed" ? "resume" : "pause" };
  }
}
