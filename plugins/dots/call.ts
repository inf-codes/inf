// Adapted from the bb Dots WebRTC flow (see ../BB-LICENSE.md).
// The native connector is independent of WebRTC. Only the optional text bridge
// consumes transcripts and mic audio here.
import { type VoiceControl, voiceBridge } from "./control/voice";
import { audioSdp, callId, record, type Signal } from "./protocol";
import { ringback } from "./ringback";

export type Phase = "microphone" | "connecting" | "live" | "reconnecting";
export type CallIssue =
  | "unsupported"
  | "microphone"
  | "speaker"
  | "lost"
  | "denied"
  | "busy"
  | "limit"
  | "failed";
export type CallControl = {
  mute(value: boolean): void;
  disableBridge(): void;
  end(): void;
};
export type Exchange = (signal: Signal) => Promise<unknown>;

function issue(e: unknown): CallIssue {
  if (record(e)) {
    if (e.code === "dots_voice_denied") return "denied";
    if (e.code === "dots_voice_busy") return "busy";
    if (e.code === "dots_voice_limit") return "limit";
  }
  return "failed";
}

export function dial(
  exchange: Exchange,
  update: (phase: Phase) => void,
  ended: (issue?: CallIssue) => void,
  control?: VoiceControl,
): CallControl {
  let stopped = false;
  let muted = false;
  let attached = false;
  let phase: Phase = "microphone";
  let peer: RTCPeerConnection | undefined;
  let channel: RTCDataChannel | undefined;
  let connection: ReturnType<typeof voiceBridge> | undefined;
  let input: MediaStream | undefined;
  let playback: HTMLAudioElement | undefined;
  let remote: string | undefined;
  let timeout: number | undefined;
  let tone: (() => void) | undefined;
  function quiet() {
    tone?.();
    tone = undefined;
  }

  function stopRemote() {
    if (!remote) return;
    const call = remote;
    remote = undefined;
    void exchange({ action: "stop", call }).catch(() => {});
  }

  function finish(reason?: CallIssue) {
    if (stopped) return;
    stopped = true;
    quiet();
    window.clearTimeout(timeout);
    window.removeEventListener("pagehide", leave);
    for (const track of input?.getTracks() ?? []) track.stop();
    if (channel?.readyState === "open") {
      try {
        channel.send(
          JSON.stringify({
            type: "application.event",
            event: { type: "application.call.user_hangup" },
          }),
        );
      } catch {}
    }
    connection?.close();
    channel?.close();
    peer?.close();
    if (playback) {
      playback.pause();
      playback.srcObject = null;
    }
    stopRemote();
    ended(reason);
  }
  function leave() {
    finish();
  }
  function live() {
    if (stopped) return;
    // Audio can precede both the attach response and the events channel.
    // Stop the dialing watchdog as soon as the conversation can be heard.
    if (phase !== "live") {
      quiet();
      window.clearTimeout(timeout);
      phase = "live";
      update(phase);
    }
    // The optional transcript bridge still needs the completed handshake.
    if (!attached || channel?.readyState !== "open") return;
    if (!connection && control && !control.signal.aborted && remote && input)
      connection = voiceBridge(control, remote, input);
    connection?.enable(!muted);
  }
  function progress() {
    if (stopped || !peer) return;
    const { connectionState: state, iceConnectionState: ice } = peer;
    if (
      state === "closed" ||
      state === "failed" ||
      ice === "closed" ||
      ice === "failed"
    )
      return finish("lost");
    if (state === "disconnected" || ice === "disconnected") {
      // Only an established call can reconnect. Keep the original timeout
      // while dialing, and don't restart the grace period on duplicate events.
      if (phase !== "live") return;
      quiet();
      connection?.enable(false);
      phase = "reconnecting";
      update(phase);
      window.clearTimeout(timeout);
      timeout = window.setTimeout(() => finish("lost"), 10000);
    } else if (
      phase === "live" ||
      (state === "connected" && (attached || phase === "reconnecting"))
    ) {
      live();
    }
  }
  async function connect() {
    if (
      !navigator.mediaDevices?.getUserMedia ||
      typeof RTCPeerConnection === "undefined"
    ) {
      return finish("unsupported");
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
      video: false,
    });
    if (stopped) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    input = stream;
    const mic = stream.getAudioTracks()[0];
    if (!mic) return finish("microphone");
    mic.enabled = !muted;
    mic.onended = () => finish("microphone");
    phase = "connecting";
    update(phase);
    // Lack of Web Audio support must not prevent a WebRTC call.
    try {
      tone = ringback(document);
    } catch {}
    timeout = window.setTimeout(() => finish("lost"), 40000);
    const pc = new RTCPeerConnection();
    peer = pc;
    pc.onconnectionstatechange = progress;
    pc.oniceconnectionstatechange = progress;
    pc.ontrack = ({ track }) => {
      if (stopped || track.kind !== "audio") return;
      track.onunmute = live;
      track.onended = leave;
      playback ??= new Audio();
      playback.onplaying = live;
      playback.srcObject = new MediaStream([track]);
      void playback.play().catch(() => finish("speaker"));
      if (track.readyState === "live" && !track.muted) live();
    };
    channel = pc.createDataChannel("oai-events");
    channel.onopen = progress;
    channel.onclose = leave;
    channel.onerror = () => finish("lost");
    channel.onmessage = ({ data }) => {
      if (typeof data !== "string" || data.length > 65536) return;
      try {
        const event = JSON.parse(data);
        connection?.received(event);
        if (event?.type === "session.closed") leave();
        if (
          event?.type === "error" ||
          (event?.type === "application.event" &&
            event.event?.type === "application.bem.error")
        )
          finish("lost");
      } catch {}
    };
    pc.addTransceiver(mic, { direction: "sendrecv" });
    const offer = await pc.createOffer();
    if (stopped) return;
    if (!audioSdp(offer.sdp)) return finish("unsupported");
    await pc.setLocalDescription(offer);
    if (stopped) return;
    const reply = await exchange({ action: "start", offer: offer.sdp });
    if (!record(reply) || !callId(reply.call)) return finish("failed");
    remote = reply.call;
    // End even when the user has hung up while the server was answering.
    if (stopped) return stopRemote();
    if (!audioSdp(reply.answer) || typeof reply.attach !== "boolean")
      return finish("failed");
    await pc.setRemoteDescription({ type: "answer", sdp: reply.answer });
    if (stopped) return;
    if (reply.attach) await exchange({ action: "attach", call: reply.call });
    if (stopped) return;
    attached = true;
    progress();
  }
  window.addEventListener("pagehide", leave);
  // Start the permission prompt in the user's click handler.
  void connect().catch((e) => finish(input ? issue(e) : "microphone"));
  return {
    mute(value) {
      muted = value;
      if (value) quiet();
      connection?.enable(!value && phase === "live");
      for (const track of input?.getAudioTracks() ?? []) track.enabled = !value;
    },
    disableBridge() {
      control = undefined;
      connection?.close();
      connection = undefined;
    },
    end: leave,
  };
}
