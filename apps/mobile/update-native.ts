import { requireOptionalNativeModule } from "expo";
import { useEffect } from "react";
import { AppState, Platform } from "react-native";
import { AndroidUpdater, type UpdateDriver } from "./updates";

interface UpdateModule extends UpdateDriver {
  addListener(
    name: "onProgress",
    callback: (event: { percent: number }) => void,
  ): { remove(): void };
  addListener(name: "onUnmetered", callback: () => void): { remove(): void };
}

const native =
  Platform.OS === "android"
    ? requireOptionalNativeModule<UpdateModule>("InfUpdates")
    : null;

export const updates = new AndroidUpdater(native);

export function useAndroidUpdates() {
  useEffect(() => {
    if (!native) return;
    let stopped = false;
    const cleanup: (() => void)[] = [];
    async function start(module: UpdateModule) {
      if (!(await updates.initialize()) || stopped) return;
      const progress = module.addListener("onProgress", ({ percent }) =>
        updates.progress(percent),
      );
      cleanup.push(() => progress.remove());
      const network = module.addListener(
        "onUnmetered",
        () => void updates.unmetered(),
      );
      cleanup.push(() => network.remove());
      const refresh = () =>
        void updates.foreground(AppState.currentState === "active");
      const activity = AppState.addEventListener(
        "change",
        (state) => void updates.foreground(state === "active"),
      );
      cleanup.push(() => activity.remove());
      // The controller measures the interval from the latest manual or
      // automatic check. A resume must not start a second six-hour timer.
      const timer = setInterval(refresh, 60_000);
      cleanup.push(() => clearInterval(timer));
      refresh();
    }
    void start(native).catch(() => {
      // A local or unsupported build should still be able to open the app.
    });
    return () => {
      stopped = true;
      for (const stop of cleanup) stop();
      void updates.foreground(false);
    };
  }, []);
}
