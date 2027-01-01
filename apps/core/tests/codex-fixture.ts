// Synthetic Responses stream for an isolated, installed Codex app-server.
export function codexResponse(
  model: string,
  index: number,
  text: string,
  options: { search?: string; inputTokens?: number; interrupt?: boolean } = {},
) {
  const { search, inputTokens } = options;
  const item = search
    ? {
        id: "fc_search",
        type: "function_call",
        call_id: "call_search",
        name: search,
        arguments: JSON.stringify({ query: "Skill test" }),
      }
    : {
        id: `msg_${index}`,
        type: "message",
        role: "assistant",
        phase: "final_answer",
        status: "completed",
        content: [{ type: "output_text", text, annotations: [] }],
      };
  const response = {
    id: `resp_${index}`,
    object: "response",
    model,
    created_at: Math.floor(Date.now() / 1000),
    status: "completed",
    output: [item],
    usage:
      inputTokens === undefined
        ? undefined
        : {
            input_tokens: inputTokens,
            input_tokens_details: { cached_tokens: 0 },
            output_tokens: 5,
            output_tokens_details: { reasoning_tokens: 0 },
            total_tokens: inputTokens + 5,
          },
  };
  const frames = [
    {
      type: "response.created",
      response: { ...response, status: "in_progress", output: [] },
    },
    {
      type: "response.output_item.added",
      output_index: 0,
      item: search
        ? { ...item, arguments: "" }
        : { ...item, status: "in_progress", content: [] },
    },
    ...(search
      ? []
      : [
          {
            type: "response.output_text.delta",
            item_id: item.id,
            output_index: 0,
            content_index: 0,
            delta: text,
          },
        ]),
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response },
  ];
  // Finish the stream immediately after the first visible delta.
  if (options.interrupt) frames.length = 3;
  return new Response(
    frames
      .map(
        (event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
      )
      .join(""),
    { headers: { "Content-Type": "text/event-stream" } },
  );
}
