function element(node: Node) {
  const root = node.getRootNode();
  if (root instanceof ShadowRoot) return root.host;
  return node instanceof Element ? node : node.parentElement;
}

function source(node: Node) {
  return element(node)
    ?.closest(".inf-latex")
    ?.querySelector(".inf-latex-source")?.firstChild;
}

// Only visit the selected part of this message tree. In the common case of
// two endpoints in the same text node, there cannot be a formula between them.
function selectedSources(range: Range) {
  const sources: Element[] = [];
  const common = range.commonAncestorContainer;
  const single = element(common)?.closest(".inf-latex");
  if (single) return [single];
  if (common.nodeType === Node.TEXT_NODE) return sources;
  const walker = document.createTreeWalker(
    common,
    NodeFilter.SHOW_ELEMENT,
    (node) => {
      if (!range.intersectsNode(node)) return NodeFilter.FILTER_REJECT;
      return node instanceof Element && node.classList.contains("inf-latex")
        ? NodeFilter.FILTER_ACCEPT
        : NodeFilter.FILTER_SKIP;
    },
  );
  while (walker.nextNode()) sources.push(walker.currentNode as Element);
  return sources;
}

// Source overlays supply native selection text (including Markdown paragraph
// breaks). Expand only boundaries inside a formula and preserve drag direction.
export function selectedMath() {
  const selection = document.getSelection();
  if (selection?.rangeCount !== 1 || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  const scope = element(range.commonAncestorContainer);
  if (
    !scope?.closest('[data-slot="message-scroller"]') ||
    scope.closest("textarea,input,[contenteditable=true]")
  )
    return;

  const hosts = selectedSources(range);
  if (!hosts.length) return;
  const first = source(range.startContainer);
  const last = source(range.endContainer);
  if (first || last) {
    const start = first ?? range.startContainer;
    const end = last ?? range.endContainer;
    const startOffset = first ? 0 : range.startOffset;
    const endOffset = last ? (last.textContent?.length ?? 0) : range.endOffset;
    if (
      start !== range.startContainer ||
      startOffset !== range.startOffset ||
      end !== range.endContainer ||
      endOffset !== range.endOffset
    ) {
      const backward =
        selection.anchorNode === range.endContainer &&
        selection.anchorOffset === range.endOffset;
      if (backward)
        selection.setBaseAndExtent(end, endOffset, start, startOffset);
      else selection.setBaseAndExtent(start, startOffset, end, endOffset);
    }
  }
  return { text: selection.toString(), hosts };
}
