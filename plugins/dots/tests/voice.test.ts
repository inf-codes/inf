import { expect, test } from "bun:test";
import { VoiceFailure, voice } from "../gateway/voice";
import { audioSdp, isOperation } from "../protocol";

const sdp =
  "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n";
const start = { action: "start", offer: sdp } as const;
const root = "thread_1";
const headers = {
  location: "/tbo/dot/voice/calls/rtc_test",
  "OpenAI-Root-Thread-ID": root,
  "OpenAI-Voice-Attachment-Owner": "client",
};

test("signaling accepts only one audio track and a data channel", () => {
  const op = {
    op: "voice",
    owner: "owner",
    dot: "one",
    room: "1".repeat(32),
    ...start,
  };
  expect(isOperation(op)).toBe(true);
  for (const offer of [
    `${sdp}m=video 9 RTP/AVP 96\n`,
    `${sdp}m=audio 9 RTP/AVP 96\r\n`,
    sdp.replace("audio ", "video "),
    sdp.replace("webrtc-datachannel", "anything"),
    sdp + "a".repeat(60000),
    "not sdp",
  ]) {
    expect(audioSdp(offer)).toBe(false);
    expect(isOperation({ ...op, offer })).toBe(false);
  }
  expect(isOperation({ ...op, headers: {} })).toBe(false);
});

test("voice attach policy comes from the response, and the service URL is never followed", async () => {
  for (const [owner, id, attach] of [
    ["voice-backend", "live_example", false],
    ["client", "rtc_example", true],
  ] as const) {
    const paths: string[] = [];
    const result = await voice(start, root, async (path, body) => {
      paths.push(path);
      expect(body).toEqual({ sdp });
      return new Response(sdp, {
        headers: {
          ...headers,
          "OpenAI-Voice-Attachment-Owner": owner,
          location: `https://another.example/${id}?ignored=1`,
        },
      });
    });
    expect(paths).toEqual([""]);
    expect(result).toEqual({ answer: sdp, call: id, attach });
  }
});

test("bad answers release a valid call ID once and never follow a malformed one", async () => {
  for (const [change, answer, stops] of [
    [{ "OpenAI-Root-Thread-ID": "other" }, sdp, 1],
    [{ "OpenAI-Voice-Attachment-Owner": "unknown" }, sdp, 1],
    [{}, `${sdp}m=video 9 RTP/AVP 96\n`, 1],
    [{}, sdp + "a".repeat(60000), 1],
    [{ location: "/calls/../unrelated" }, sdp, 0],
  ] as const) {
    const paths: string[] = [];
    await expect(
      voice(start, root, async (path) => {
        paths.push(path);
        return path === ""
          ? new Response(answer, { headers: { ...headers, ...change } })
          : new Response(null, { status: 204 });
      }),
    ).rejects.toBeInstanceOf(VoiceFailure);
    expect(paths).toEqual(stops ? ["", "/rtc_test/stop"] : [""]);
  }
  await expect(
    voice(start, root, async () => new Response(null, { status: 429 })),
  ).rejects.toMatchObject({ status: 429 });
});
