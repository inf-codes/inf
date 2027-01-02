import { audioSdp, callId, type Signal } from "../protocol.ts";

export class VoiceFailure extends Error {
  constructor(public readonly status = 502) {
    super("Could not establish Dot voice");
  }
}

export async function voice(
  signal: Signal,
  root: unknown,
  post: (path: string, body?: object) => Promise<Response>,
) {
  async function control(id: string, action: "attach" | "stop") {
    const response = await post(`/${id}/${action}`);
    await response.body?.cancel();
    if (!response.ok) throw new VoiceFailure(response.status);
    return { ok: true };
  }
  if (signal.action !== "start") return control(signal.call, signal.action);
  const response = await post("", { sdp: signal.offer });
  if (!response.ok) {
    await response.body?.cancel();
    throw new VoiceFailure(response.status);
  }
  // Take only the validated ID. Never follow a service-supplied URL.
  const call = response.headers
    .get("location")
    ?.split("?")[0]
    .split("/")
    .at(-1);
  if (!callId(call)) {
    await response.body?.cancel();
    throw new VoiceFailure();
  }
  try {
    const remote = response.headers.get("OpenAI-Root-Thread-ID");
    const owner =
      response.headers.get("OpenAI-Voice-Attachment-Owner") ?? "client";
    if (
      (remote && root && remote !== root) ||
      (owner !== "client" && owner !== "voice-backend") ||
      !response.body
    )
      throw new VoiceFailure();
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let answer = "";
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        answer += decoder.decode(value, { stream: true });
        if (answer.length > 60000) throw new VoiceFailure();
      }
      answer += decoder.decode();
    } finally {
      await reader.cancel();
    }
    if (!audioSdp(answer)) throw new VoiceFailure();
    return { answer, call, attach: owner === "client" };
  } catch (error) {
    await control(call, "stop").catch(() => {});
    throw error;
  }
}
