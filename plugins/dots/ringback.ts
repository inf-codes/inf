// This local dialing cue is independent of the WebRTC microphone and speaker.
// Never queue it behind a future gesture or resume it when the app regains focus.
export function ringback(page: Document) {
  const view = page.defaultView;
  if (!view?.AudioContext || page.hidden || !page.hasFocus()) return;
  const context = new view.AudioContext();
  let tone: OscillatorNode | undefined;
  let gain: GainNode | undefined;
  let closed = false;
  function stop() {
    if (closed) return;
    closed = true;
    view?.removeEventListener("blur", stop);
    page.removeEventListener("visibilitychange", stop);
    context.onstatechange = null;
    gain?.disconnect();
    tone?.disconnect();
    void context.close().catch(() => {});
  }
  try {
    if (context.state !== "running") {
      stop();
      return;
    }
    tone = context.createOscillator();
    gain = context.createGain();
    tone.frequency.value = 425;
    tone.connect(gain).connect(context.destination);
    const now = context.currentTime;
    gain.gain.value = 0;
    for (let i = 0; i < 3; i++) {
      const start = now + i * 4 + 0.65;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(0.035, start + 0.035);
      gain.gain.setValueAtTime(0.035, start + 0.94);
      gain.gain.linearRampToValueAtTime(0, start + 1);
    }
    view.addEventListener("blur", stop);
    page.addEventListener("visibilitychange", stop);
    context.onstatechange = () => {
      if (context.state !== "running") stop();
    };
    tone.onended = stop;
    tone.start(now);
    tone.stop(now + 10);
    return stop;
  } catch {
    stop();
  }
}
