# Chat renderer

## Message disclosures

An explicit open or close survives navigation, streaming and row unmounts
in the current window. Until the first gesture, each control follows its
own default, including automatic changes when work finishes. Changing a
child does not change the surrounding group.

`useDisclosure` keeps up to 1,024 recently changed entries per dispatch
in memory. The key includes the owner's device-group scope when published,
the local device, node, chat, turn and control. Forks start with their own
defaults. Nothing is written to browser storage or sent to the node. Closing
the window or evicting an entry restores the component default on remount.

Use the invocation ID for both a live call and its detailed result. Pass an
array of invocation keys for a run so older or newer members can join it.
Repeated files use the journal position, file name and a local occurrence
number. Child patches also include the subagent and step IDs. Identical
legacy rows with no unique identity are distinguishable only by their order.
Markdown previews and fenced patches use absolute UTF-16 offsets within the
reply.

The timeline, composer and subagent view share a journal reader for the
active device group. Only committed views attach a reader. A hidden or
interrupted render cannot retire it. Changing groups retires queued reads
and late replies, even if the bridge and local IDs are reused. For older
owners without a scope, use a group scope only if the peers that publish
one agree. With no such hint the connection and device IDs are the fallback.

Question widgets separately keep up to 32 unsent answers each while mounted.
Resolving the question, changing turns or disabling the widget clears its
draft. Secret fields and the contents of embedded frames stay outside both
caches.

Messages delivered by another chat use the owner's `origin` metadata and
keep their original model role. The navigation rail shows only the source.
Each delivery starts collapsed on every visit. Open rows survive streaming
and virtualization within that visit, without entering the longer-lived
`useDisclosure` cache. The short task number opens a selectable full ID
with a separate copy action.

Run the production browser checks from the repository root with Chrome.
They use synthetic messages, keyboard and touch input and a mock bridge.
The Inf Control test connects both pages to an isolated Rust runtime and
loopback relay with a local test provider.

```sh
bun test ./plugins/chat-renderer ./plugins/inline-vis ./plugins/ask-user-question
bun run --cwd apps/app-frontend build
bun run --cwd apps/app-frontend build:mobile
bun test ./apps/app-frontend/tests/inf-control.browser.ts
bun test ./apps/app-frontend/tests/code-scheme.browser.ts
bun test ./apps/app-frontend/tests/mobile-page.browser.ts ./apps/app-frontend/tests/inline-vis.browser.ts ./apps/app-frontend/tests/ask-user-question.browser.ts
```

## Image previews

Chat images and plugin screenshots share the image and toolbar controls.
The catalog floats them over the plugin page and blurs only the content
underneath. The page stays interactive. A vertical swipe on a fitted
screenshot scrolls the page. A horizontal swipe switches screenshots.
Only chat opens a dialog and mounts the annotation editor with its draft
and keyboard shortcuts.

## Image annotations

Open an image from the composer, a sent message or a generated image card.
Use **Annotate** or **C**. Tap for a point or drag a rectangle in any direction.
When zoomed in, use the hand button to pan, then toggle it off to draw.

With keyboard focus on the image, use the arrow keys to position a point.
Hold **Alt** for single-pixel steps or **Shift** to extend a rectangle.
Press **Enter** to start a note, **Shift + Enter** for a line break and
**Enter** again to save it. **Esc** cancels the current note. Select a mark
or list entry to highlight the pair. Edit or remove individual notes, or
use **Clear**. Undo with the curved arrow or **Ctrl/Command + Z**.

With no editor open, **Done** or **Esc** adds a marked image and an editable
numbered list to the active draft. An empty list adds nothing. The original
and chat history stay unchanged. Select **Send** separately.

If you selected a project image with `@`, both files stay bound to the same
project and node, even after you remove the original. The copy and list use
only the source filename. Existing text and selected skills such as `$review`
keep their positions. To free space, clear the notes and close the viewer,
then remove unnecessary attachments before annotating again.

### Implementation and verification

The viewer measures points relative to the displayed, oriented image.
The export draws the decoded raster and numbered marks on a separate canvas
bounded to 4,096 pixels per side and 12 megapixels. It tries PNG first,
then JPEG and the composer compression path if the copy exceeds the remaining
byte budget. A single draft update appends an inline file token and plain
text after checking the active destination, draft revision, file count,
bytes and expanded message length. The regular upload and send path handles
both files.

Run these checks from the repository root with the pinned Bun version.
The browser tests use the packaged WebView document, synthetic files and
a mock bridge. They need Chrome and no running server.

```sh
bun test ./plugins/chat-renderer/annotations.test.ts ./plugins/chats/attachments.test.tsx
bun run --cwd apps/app-frontend build:mobile
bun test ./apps/app-frontend/tests/image-annotations.browser.ts ./apps/app-frontend/tests/image-generation.browser.ts
```
