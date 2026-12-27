// A tap can arrive between native readiness and React mounting the workbench.
// Keep only the most recent destination. Never interpret a push as a URL.
export interface Destination {
  nodeId: string;
  chatId: string | null;
}
let pending: Destination | undefined;
let listener: ((destination: Destination) => void) | undefined;

export function openNotification(destination: Destination) {
  if (listener) listener(destination);
  else pending = destination;
}

export function listenMobile(open: (destination: Destination) => void) {
  listener = open;
  if (pending) {
    const destination = pending;
    pending = undefined;
    open(destination);
  }
  return () => {
    listener = undefined;
  };
}
