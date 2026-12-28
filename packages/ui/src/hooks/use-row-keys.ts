import { useMemo, useState } from "react";

// A fresh snapshot can change row heights without changing the order. Reuse
// the key array so the virtualizer measures those rows in the existing layout.
export function useRowKeys<K extends string>(
  items: readonly Record<K, string>[],
  id: K,
  prefix = "",
) {
  const next = useMemo(
    () => items.map((item) => prefix + item[id]),
    [items, id, prefix],
  );
  const [keys, setKeys] = useState(next);
  const same = useMemo(
    () =>
      next === keys ||
      (next.length === keys.length &&
        next.every((key, index) => keys[index] === key)),
    [keys, next],
  );
  if (same) return keys;
  setKeys(next);
  return next;
}
