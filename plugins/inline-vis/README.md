# Inline Vis

Inline Vis is an optional Inf V1 plugin for reading charts, mockups and reports directly in chat on a computer or phone. With the plugin enabled, highlight text in a message and choose **Visualize**. Review the quotation and the skill in your draft, add any instructions and send when ready.

For a new request, type `$visualize` and choose `$inf.inline-vis:inline-vis` from the composer suggestions. The full mention gives the agent formatting instructions without exposing a callable tool. The agent can draw an inline chart without file write access.

If a completed reply ends with a standalone `visualize {"path":"chart.html"}` from another viewer, expand the notice to see the original reference. **Redraw in chat** prepares a draft asking the agent to use the data from the conversation. Inf never opens that path or runs external scripts.

## Show a preview

Use an `inline-vis` code fence for a short HTML fragment.

````text
```inline-vis
<div style="color:var(--foreground)">
  <strong>Storage · 36 of 50 GB</strong>
  <progress style="width:100%;accent-color:var(--primary)" value="36" max="50">72%</progress>
</div>
```
````

To show a file, place one directive on its own line in an assistant reply.

```text
::inline-vis{file="charts/usage.html"}
::inline-vis{source="workspace" file="reports/summary.md" height="480"}
```

The chat renderer offers up to eight top-level previews per answer to `chat.widgets/v1` with the tag `INLINE_VIS`. A closed fence supplies `data.html`. While a fence streams, `data.writing` shows progress. Empty and unfinished fences fall back to code when the reply ends. A completed answer can supply `data.directive` as a literal line. Quoted examples, user messages, tool output and forwarded messages never trigger file reads. Disable the plugin to see the normal reply.

## Read and inspect

- Use **Show source** or **Copy source** to inspect the original text. **Reload file** reads the latest workspace version. Previewing a file can display content that has changed since the reply was written.
- HTML starts at 320 pixels and Markdown at 256 pixels. Choose `height` from 80 through 2000 pixels for a file. Shorter previews can expand to 800 pixels. Longer content scrolls inside the frame. The parent never accepts size or navigation messages.
- Use responsive HTML, inline CSS, disclosure elements and inline SVG. Theme variables include `--background`, `--foreground`, `--muted`, `--muted-foreground`, `--border`, `--primary`, `--chart-1` through `--chart-5` and `--radius`. Changing the Inf theme regenerates the frame and resets its scroll position.
- Markdown supports GitHub-style tables, task lists and strikethrough. Raw HTML remains text. Images become alt text and links retain their labels.

## Safety and limits

The server exposes one read-only `preview({ chatId, file })` RPC. It resolves the workspace through `ctx.chats.get` and reads only that path with `ctx.files.read`. Use a relative path ending in .html, .htm, .md or .markdown. Core applies its protected path, link and UTF-8 checks and limits files to 128 KiB. Inline HTML uses the same byte limit and chat's Markdown length guard. Very complex documents fall back to source inspection.

Both formats pass through an inert template and a DOMPurify allowlist. The preview runs in an opaque `sandbox=""` iframe with a deny-by-default content security policy, inline styles only and no referrer. Scripts, form actions, networking, embedded frames, remote or sibling assets, links and downloads are disabled. The page has no bridge to Inf, storage, clipboard or files. The trusted controls outside it handle explicit user actions.

## Checks

From the repository root run `bun test ./plugins/inline-vis/tests ./plugins/chat-view/tests` and `bun run --cwd plugins/inline-vis typecheck`. With Chrome installed, run `INF_INLINE_VIS_BROWSER=1 bun test ./plugins/inline-vis/tests/browser.test.ts` to mount the plugin in an isolated runtime with synthetic files and blocked network requests.

Adapted from [bb Inline Vis](https://github.com/get-bb/bb/tree/main/plugins/inline-vis) for Inf's workspace API and offline WebViews.
