# LaTeX

This optional built-in plugin is enabled by default. The shared catalog
stores the device group's choice. Switching the plugin changes the current
view without rewriting history or the draft.

Use `$x_i$` or `\(x_i\)` in a sentence. Put `$$` on separate lines or use
`\[...\]` for display math. The plugin also recognizes short forms such as
`(T>0)`, stand-alone bracketed equations and paragraphs of TeX, including
aligned calculations and matrices. Wrap literal examples in code spans
or fences. Leave unfinished, unsupported or over-budget input as text.

## How it works

The `chat-renderer.text` slot receives the original message before Markdown.
The plugin returns source ranges to the shared Markdown renderer. Each
opaque range has the original UTF-16 length, so patches, links, artifact
references and plugin directives keep their source offsets. A provider's
final marker stays outside the ranges. The chat renderer decides when to
show it and remembers expanded patches and notices across history windows.
User messages retain plain text and attachment chips. A live response caches
completed paragraphs when a later chunk cannot change their interpretation.

The desktop loads KaTeX, CSS and WOFF2 fonts locally on demand. The phone
includes the same resources in its self-contained page. Each expression has
isolated macro state, disabled trust and limits on source size, nesting,
commands, cells, expansion and layout. The visual representation and MathML
share a shadow stylesheet. A selectable source layer maps even a partial
selection to a complete `\(...\)` or `\[...\]` expression. The
`chats.widgets` action appends that selection to the current draft. Copying
a whole reply uses the original message.

## Verification

Run the following from the repository root with the pinned Bun version
and Chrome. The browser test uses synthetic chats and the packaged pages.

```sh
bun test ./plugins/latex ./plugins/chat-renderer ./plugins/plugins/catalog.test.tsx
bun run --cwd apps/app-frontend build --no-emptyOutDir
bun run --cwd apps/app-frontend build:mobile
bun test ./apps/app-frontend/tests/latex.browser.ts
```

[Better LaTeX](https://github.com/ZhenHuangLab/bb-better-latex/tree/18dde22266c9e199d2e2294cf7c1f30c6a01cb51)
by Zhen Huang inspired the supported notation and selection behavior.
The implementation uses Inf's message and draft APIs and the
[KaTeX](https://katex.org/) renderer. See [third-party notices](THIRD_PARTY_NOTICES.md).
