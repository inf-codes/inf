export const maxLength = 2048;

// trust:false also covers any commands KaTeX adds in the future. Reject
// resource commands up front because KaTeX can print them in its error color
// without throwing. Never share macro state between messages.
const unsupported =
  /\\(?:href|url|includegraphics|html\w*|class|style|input|include|usepackage|def|gdef|edef|xdef|let|global|futurelet|newcommand|renewcommand|providecommand|csname|expandafter|catcode|require)(?![A-Za-z])/i;

export function prepare(body: string) {
  if (!body || body.length > maxLength || unsupported.test(body)) return;
  let depth = 0;
  let commands = 0;
  let cells = 0;
  for (let i = 0; i < body.length; i++) {
    switch (body[i]) {
      case "\\":
        if (++commands > 160) return;
        i++;
        break;
      case "{":
        if (++depth > 32) return;
        break;
      case "}":
        if (--depth < 0) return;
        break;
      case "&":
        if (++cells > 128) return;
    }
  }
  if (depth !== 0) return;

  // Models often put literal identifiers inside text commands.
  return body.replace(/\\text(?:tt|rm|sf|bf|it)?\{[^{}]*\}/g, (label) =>
    label.replace(/\\.|[_&]/g, (c) => (c.length === 1 ? `\\${c}` : c)),
  );
}

export function canonical(body: string, display: boolean) {
  return display ? `\\[\n${body}\n\\]` : `\\(${body}\\)`;
}
