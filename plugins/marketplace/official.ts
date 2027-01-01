// Core 1.3.0 checks every six hours. Let the signed launcher ask it to
// refresh while this window is visible. The selected computer still owns
// the download, signature checks and activation, including busy workers.
export function watchOfficial(refresh: () => Promise<unknown>) {
  let pending = false;
  let next = 0;
  async function check() {
    if (pending || document.hidden || !navigator.onLine || Date.now() < next)
      return;
    pending = true;
    next = Date.now() + 15000;
    try {
      await refresh();
    } catch {
      // Manual checks report errors. Keep the last signed set while offline.
    } finally {
      pending = false;
    }
  }
  const timer = window.setInterval(check, 60000);
  window.addEventListener("online", check);
  window.addEventListener("focus", check);
  document.addEventListener("visibilitychange", check);
  return {
    check,
    stop() {
      window.clearInterval(timer);
      window.removeEventListener("online", check);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    },
  };
}
