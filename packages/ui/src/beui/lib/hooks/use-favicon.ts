// The chat works offline. A favicon request would disclose the source list
// before the reader has chosen to open a link.
export function useFavicon(_url?: string): {
  src: string | null;
  ref: undefined;
} {
  return { src: null, ref: undefined };
}
