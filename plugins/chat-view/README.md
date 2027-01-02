# Chat view

This plugin provides the conversation area in `workbench.main/v1` and the
rename command in `workbench.header.actions/v1`. It renders the workbench's
selected chat. A different implementation can use the same two slots.
An unsent draft can use the same composer before the first turn exists.

The timeline opens on the newest 20 turns available in the snapshot.
**Show previous messages** prepends earlier turns while keeping the visible
turn in place. The right edge jumps between individual prompts and replies. The shared virtual list measures mounted rows and retains the current reply. The down arrow
returns to the latest reply and resumes following updates. The current window
remembers reading positions for up to 32 chats. If the owner sets
`chat.hasMore`, the view fetches older pages through
`inf.conversation/page` using an exclusive `beforeTurnId`. An empty
snapshot loads the latest page automatically. Overlapping snapshots keep the
loaded prefix and replace the more recent rows. Explicit export fetches the
rest of the conversation, stopping if the dialog closes.

## Message actions

Select text within a single prompt or reply to open the selection bar.
**Quote** appends a Markdown quote to your draft. **Reply** adds a blank
line after the quote so you can start typing. **Copy** copies just the selected
text and offers manual copying when clipboard access fails. Tab moves focus
from the message to the bar. Escape or a click outside dismisses it.
While a chat is archived or waiting for an answer, the bar omits draft actions.
Plugins can contribute [selection actions](../../packages/ui-runtime/README.md#chat-text-selection).

Inf Control deliveries appear on the left with a link to the source chat.
Only the first input of a turn attributed to Inf Control by Core is eligible.
Copy and export omit the routing header. The model still receives the original
input, and its reply stays in the timeline. Pasted headers and old forks
without a verifiable initiator remain ordinary messages.

- **Retry in composer** adds the original prompt and its attachments to
  the draft. **Quote in composer** adds the reply as a Markdown quotation.
  Both dispatch a cancelable `inf:compose` event on the window containing
  `{chatId, text, attachments?}` in `detail`. The composer calls
  `preventDefault()` when it accepts the edit. The user sends separately.
- **Retry turn** opens a confirmation for failed, stopped and interrupted
  turns. A confirmed retry starts a new read-only request with the original
  prompt and attachments. A disconnected turn might already have run.
- **Error details** reveals the original diagnostic for a failed turn and lets
  you copy it. The summary shows a time limit only when Core recorded one.
  Review any changes before asking the agent to continue in a new message.
- **Forward message** delivers a text-only note to another unarchived chat
  on the same node. No provider starts. Only an explicit `turn.origin`
  creates a collapsed receipt with the source, text and task ID.
- **Fork chat from here** passes a completed turn and a fresh operation ID
  to `inf.conversation/fork`, then opens the returned chat. If delivery fails,
  retrying the same action uses the same operation ID while the row is mounted.
- **Export chat** copies or downloads a Markdown transcript of the chat,
  including messages outside the visible page. It includes attachment names
  and excludes attachment bytes and activity details.
- Archived chats retain reading, copying, export and restore controls.
  Editable chats expose `chat.message.actions/v1` with `{message, turn}`.
  A structured interaction uses `chat.questions/v1` until answered.

## Rendering and attachments

Markdown is rendered as React elements with GitHub-flavored Markdown support.
Embedded HTML stays text. External image references render as labels.
HTTP(S) links copy the destination without navigating the workbench.
Markdown above 100,000 UTF-16 code units displays as plain text.
KaTeX produces MathML for recognized formulas and leaves unsupported
commands readable as source. Code blocks and unified patches use the
workbench's syntax theme. Only explicit provider citations become external
source links. Their queries and fragments are stripped and local icons avoid
fetching favicons.

The view inserts activity at the supplied UTF-16 offset in the answer. It
groups adjacent commands, shows a timer after five seconds, and preserves
expanded output across updates. Switching chats or nodes restores explicit
open and closed states for commands, groups, patches and forwarded messages.
The client remembers up to 1,024 choices in memory, scoped to the network,
node, chat and turn. Reloading the window clears these choices.
Child activity belongs to the matching
agent. Plans, file changes, nested tools, steers and token totals use the
provider's supplied data.

Inline images load near the viewport. For chunked attachments the sending
window can reuse small local thumbnails from the last four batches. Other
devices and reloaded windows show file names until the user opens a file.
Opening one requests only that original from `inf.conversation/attachments`.
Generated images set `output: true`. Text previews show the first 100,000
UTF-16 code units. Copy and download preserve the full text. Image previews
accept PNG, JPEG and WebP.
On a touch screen, swipe down to close a fitted image in the chat or draft.
When zoomed in, drag to pan. While annotating, drag to mark an area.

To annotate an image, choose **Annotate**, tap a point or drag a rectangle
and write a note. With the canvas focused, use arrow keys to position a
point, Shift to extend a region and Enter to start writing. Select a saved
note to edit it. **Add to draft** appends a numbered image copy and an
editable list. Before encoding, the view asks `inf:compose-budget` how many
bytes the next file can contain. If no encoding fits, the notes stay open.
The original file and conversation remain unchanged.

## Verification

With Chrome and a current Core build, run the focused integration tests
from the repository root.

```sh
bun run --cwd plugins/chat-view typecheck
bun test ./plugins/chat-view/tests
bun test ./packages/ui-runtime/tests/{timeline,turn-failure,image-swipe,disclosure,incoming,questions,appearance}.browser.ts
```

The tests cover responsive snapshots, clipboard and draft behavior,
untrusted Markdown, history navigation, diff colors, attachment markup,
archived threads and a real Core fork and question round trip.
