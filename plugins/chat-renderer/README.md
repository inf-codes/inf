# Image annotations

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

## Implementation and verification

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
