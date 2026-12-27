import { access, type Marker, markers } from "../slot-catalog/model";

type Box = { left: number; top: number; right: number; bottom: number };

function adjacent(marker: Element, forward: boolean) {
  let node = forward
    ? marker.nextElementSibling
    : marker.previousElementSibling;
  while (node instanceof HTMLTemplateElement)
    node = forward ? node.nextElementSibling : node.previousElementSibling;
  return node?.getBoundingClientRect();
}

function bounds(start: Marker) {
  const parent = start.parentElement;
  if (!parent?.getClientRects().length) return;
  let end = start.nextElementSibling;
  let box: Box | undefined;
  while (end && end.getAttribute("data-inf-end") !== start.dataset.infSlot) {
    if (!(end instanceof HTMLTemplateElement)) {
      const rect = end.getBoundingClientRect();
      if (rect.width && rect.height) {
        box = box
          ? {
              left: Math.min(box.left, rect.left),
              top: Math.min(box.top, rect.top),
              right: Math.max(box.right, rect.right),
              bottom: Math.max(box.bottom, rect.bottom),
            }
          : rect;
      }
    }
    end = end.nextElementSibling;
  }
  if (!end) return;
  if (box) return box;

  // Empty slots have no box. Mark the insertion edge between their siblings.
  const rect = parent.getBoundingClientRect();
  const next = adjacent(end, true);
  const previous = adjacent(start, false);
  const style = getComputedStyle(parent);
  const row = style.display.includes("flex") && style.flexDirection === "row";
  const x = row
    ? (next?.left ?? previous?.right ?? rect.left)
    : rect.left + rect.width / 2;
  const y = row
    ? rect.top + rect.height / 2
    : (next?.top ?? previous?.bottom ?? rect.top);
  return { left: x - 3, top: y - 3, right: x + 3, bottom: y + 3 };
}

const clamp = (n: number, max: number) => Math.max(0, Math.min(n, max));

export function measure(width: number, height: number) {
  const sheet = document.querySelector('[data-slot="sheet-content"]');
  const seen = new Set<string>();
  const occupied: Box[] = [];
  const result = [];
  for (const start of markers()) {
    if (sheet && !sheet.contains(start)) continue;
    const name = start.dataset.infSlot;
    const type = access(name, start.dataset.builtin !== undefined);
    if (type === "service" || seen.has(name)) continue;
    const rect = bounds(start);
    if (
      !rect ||
      rect.right <= 0 ||
      rect.bottom <= 0 ||
      rect.left >= width ||
      rect.top >= height
    )
      continue;
    seen.add(name);
    const left = Math.max(1, rect.left);
    const top = Math.max(1, rect.top);
    const right = Math.min(width - 1, rect.right);
    const bottom = Math.min(height - 1, rect.bottom);
    const labelWidth = Math.min(name.length * 6.7 + 12, width - 8);
    const x = clamp(left + 3, width - labelWidth - 4);
    // Keep labels near the slot, moving crowded ones to the nearest free line.
    let y = clamp(top >= 22 ? top - 20 : top + 3, height - 22);
    for (let step = 0; step < height / 10; step++) {
      const candidate = y + (step % 2 ? -1 : 1) * Math.ceil(step / 2) * 21;
      if (candidate < 0 || candidate + 19 > height) continue;
      if (
        occupied.every(
          (other) =>
            other.left >= x + labelWidth + 2 ||
            other.right + 2 <= x ||
            other.top >= candidate + 20 ||
            other.bottom + 2 <= candidate,
        )
      ) {
        y = candidate;
        break;
      }
    }
    occupied.push({ left: x, right: x + labelWidth, top: y, bottom: y + 18 });
    result.push({
      name,
      type,
      left,
      top,
      right,
      bottom,
      x,
      y,
      labelWidth,
      inSheet: !!sheet,
    });
  }
  return result;
}
