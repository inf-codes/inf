// Image dialogs cover the whole window. Only consumers that need an exposed
// editor subscribe, so starting an annotation never refreshes the transcript.
const listeners = new Set<() => void>();
let count = 0;

export const previewActivity = {
  enter() {
    if (++count === 1) for (const listener of listeners) listener();
    return () => {
      if (--count === 0) for (const listener of listeners) listener();
    };
  },
  active: () => count !== 0,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};
