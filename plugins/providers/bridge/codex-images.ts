type ImageRequest = {
  threadId: string;
  turnId: string;
  itemId: string;
  index: 0;
};

interface Session {
  codexThreadId: string | null;
  openCodexTurnIds: Set<string>;
}

// The pinned translator expects the older inline shape. Resolve a stored
// generation on the existing app-server connection before translating it.
// Neither the file ID nor a path from the notification is a read capability.
export async function codexImage(
  method: string,
  params: {
    threadId: string;
    turnId: string;
    item: Record<string, unknown>;
  },
  session: Session,
  read: (request: ImageRequest) => Promise<unknown>,
) {
  const { threadId, turnId, item } = params;
  const { id, status, failure, revisedPrompt } = item;
  if (
    threadId !== session.codexThreadId ||
    !session.openCodexTurnIds.has(turnId) ||
    typeof id !== "string" ||
    !id ||
    id.length > 512
  )
    return;

  const completed = method === "item/completed";
  const cancelled =
    status === "cancelled" ||
    status === "canceled" ||
    status === "declined" ||
    status === "interrupted";
  const failed =
    failure != null ||
    status === "failed" ||
    status === "error" ||
    (completed && status !== "completed" && !cancelled);
  let result = "";
  if (completed && !failed && !cancelled) {
    if (typeof item.result === "string" && item.result) {
      result = item.result;
    } else if (typeof item.fileId === "string" && item.fileId) {
      try {
        const reply = await read({ threadId, turnId, itemId: id, index: 0 });
        if (
          reply &&
          typeof reply === "object" &&
          "result" in reply &&
          typeof reply.result === "string"
        )
          result = reply.result;
      } catch {
        // An unavailable image must not drop the rest of the answer.
      }
    }
  }
  return {
    threadId,
    turnId,
    item: {
      type: "imageGeneration",
      id,
      status: cancelled
        ? "declined"
        : failed
          ? "failed"
          : completed
            ? "completed"
            : "inProgress",
      revisedPrompt: typeof revisedPrompt === "string" ? revisedPrompt : null,
      transparentBackground: item.transparentBackground === true,
      failure: null,
      result:
        result.length <= 4 * Math.ceil((8 * 1024 * 1024) / 3) + 32
          ? result
          : "",
    },
  };
}
