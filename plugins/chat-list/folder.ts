import { open } from "@tauri-apps/plugin-dialog";

// Only the local computer can present a native directory picker.
// A remote path is entered explicitly and resolved by its own server.
export function pickProjectFolder(): Promise<string | null> {
  return open({ directory: true, multiple: false, recursive: false });
}
