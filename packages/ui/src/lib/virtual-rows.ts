/** Offsets and inverse lookups are logarithmic, including when a live row grows. */
export class RowLayout {
  private readonly tree: Float64Array;
  private readonly sizes: Float64Array;
  readonly indices = new Map<string, number>();

  constructor(
    readonly keys: readonly string[],
    measured: ReadonlyMap<string, number>,
    estimate: number,
  ) {
    this.sizes = new Float64Array(keys.length);
    this.tree = new Float64Array(keys.length + 1);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      this.indices.set(key, i);
      this.sizes[i] = measured.get(key) ?? estimate;
      const slot = i + 1;
      this.tree[slot] += this.sizes[i];
      const parent = slot + (slot & -slot);
      if (parent < this.tree.length) this.tree[parent] += this.tree[slot];
    }
  }

  measure(index: number, height: number) {
    const delta = height - this.sizes[index];
    if (!delta) return;
    this.sizes[index] = height;
    for (let i = index + 1; i < this.tree.length; i += i & -i)
      this.tree[i] += delta;
  }

  offset(index: number) {
    let y = 0;
    for (let i = index; i > 0; i -= i & -i) y += this.tree[i];
    return y;
  }

  at(y: number) {
    let index = 0;
    for (
      let bit = 1 << (31 - Math.clz32(this.keys.length));
      bit > 0;
      bit >>= 1
    ) {
      const next = index + bit;
      if (next < this.tree.length && this.tree[next] <= y) {
        y -= this.tree[next];
        index = next;
      }
    }
    return Math.min(index, this.keys.length - 1);
  }

  // The small inner buffer prevents a React update on each row boundary.
  window(top: number, height: number, previous?: RowRange): RowRange {
    const pad = Math.max(240, height * 0.75);
    if (
      previous &&
      (previous.first === 0 || this.offset(previous.first) <= top - pad / 2) &&
      (previous.end === this.keys.length ||
        this.offset(previous.end) >= top + height + pad / 2)
    )
      return previous;
    return {
      first: Math.max(0, this.at(top - pad)),
      end: this.at(top + height + pad) + 1,
    };
  }
}

export interface RowRange {
  first: number;
  end: number;
}

/** Separate gaps let focused, selected and live rows stay in normal DOM order. */
export function rowSlice(
  layout: RowLayout,
  range: RowRange,
  retained: readonly number[],
  from = 0,
  to = layout.keys.length,
) {
  const rows: { index: number; before: number }[] = [];
  let cursor = from;
  function add(index: number) {
    if (index < cursor || index >= to) return;
    rows.push({
      index,
      before:
        cursor === index ? 0 : layout.offset(index) - layout.offset(cursor),
    });
    cursor = index + 1;
  }
  for (const index of retained) if (index < range.first) add(index);
  for (let i = Math.max(from, range.first); i < Math.min(to, range.end); i++)
    add(i);
  for (const index of retained) if (index >= range.end) add(index);
  return { rows, after: layout.offset(to) - layout.offset(cursor) };
}
