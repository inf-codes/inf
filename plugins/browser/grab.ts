// Runs in the subframe's realm. Do not expose native commands to the page.
if (
  window !== window.top &&
  window.parent === window.top &&
  ["http:", "https:"].includes(location.protocol) &&
  ["localhost", "127.0.0.1"].includes(location.hostname)
) {
  const { getElementAtPoint, getElementContext } =
    require("react-grab/primitives") as typeof import("react-grab/primitives");
  let channel: MessagePort | undefined;
  let active = false;
  let marker: HTMLDivElement | undefined;
  let last = "";

  function select(enabled: boolean) {
    active = enabled;
    if (marker) marker.hidden = true;
  }

  function locationChanged() {
    if (!channel || location.href === last) return;
    last = location.href;
    channel.postMessage({ url: last });
  }
  window.addEventListener("message", (e) => {
    if (e.source !== window.parent || e.data !== "inf-browser" || !e.ports[0])
      return;
    channel?.close();
    channel = e.ports[0];
    last = "";
    locationChanged();
    channel.onmessage = ({ data }) => {
      if (data === "back") history.back();
      if (data === "forward") history.forward();
      if (data === "reload") location.reload();
      select(data === "pick");
      if (active) channel?.postMessage({ picking: true });
    };
  });
  window.addEventListener("hashchange", locationChanged);
  window.addEventListener("popstate", locationChanged);
  // SPA pushState and replaceState do not fire a navigation event.
  window.setInterval(locationChanged, 400);

  window.addEventListener(
    "pointermove",
    (event) => {
      if (!active) return;
      const target = getElementAtPoint(event.clientX, event.clientY);
      if (!marker) {
        marker = document.createElement("div");
        marker.setAttribute("data-react-grab-ignore", "");
        marker.style.cssText =
          "position:fixed;pointer-events:none;z-index:2147483647;outline:2px solid #4985ff;background:#4985ff26;border-radius:3px";
        document.documentElement.append(marker);
      }
      marker.hidden = !target;
      if (!target) return;
      const { x, y, width, height } = target.getBoundingClientRect();
      Object.assign(marker.style, {
        left: `${x}px`,
        top: `${y}px`,
        width: `${width}px`,
        height: `${height}px`,
      });
    },
    true,
  );
  window.addEventListener(
    "keydown",
    (event) => {
      if (!active || event.key !== "Escape") return;
      select(false);
      channel?.postMessage({ cancel: true });
    },
    true,
  );
  for (const kind of [
    "pointerdown",
    "mousedown",
    "pointerup",
    "mouseup",
    "click",
  ] as const) {
    window.addEventListener(
      kind,
      async (event) => {
        if (!active || !event.isTrusted) return;
        event.stopImmediatePropagation();
        event.preventDefault();
        if (kind !== "click") return;
        select(false);
        const reply = channel;
        try {
          const element = getElementAtPoint(event.clientX, event.clientY);
          if (!element) throw Error();
          const context = await getElementContext(element);
          reply?.postMessage({ snippet: context.snippet.slice(0, 8192) });
        } catch {
          reply?.postMessage({ error: true });
        }
      },
      true,
    );
  }
}
