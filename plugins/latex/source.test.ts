import { expect, test } from "bun:test";
import { renderToString } from "katex";
import { formulas, streamingFormulas } from "./source";
import { canonical, prepare } from "./tex";

function read(text: string) {
  return formulas(text).flatMap(({ body, display }) =>
    body ? [canonical(body, display)] : [],
  );
}

const raw = String.raw;

test("delimiters and TeX survive emphasis, subscripts, Chinese prose, adjacent code and CRLF", () => {
  const expression = raw`\mathbf{c}0 = (c{0,x},; c_{0,z})`;
  expect(read(`$${expression}$ 是 degree-0（常数项）系数。`)).toEqual([
    canonical(expression, false),
  ]);
  expect(
    read(
      raw`$x$, $E=mc^2$, $\mathbf{c}_0$, $x^*y+xy^*$, $f(x)$, $xy$, \(1/2\) and $$z$$ here`,
    ),
  ).toEqual(
    [
      "x",
      "E=mc^2",
      raw`\mathbf{c}_0`,
      "x^*y+xy^*",
      "f(x)",
      "xy",
      "1/2",
      "z",
    ].map((body) => canonical(body, false)),
  );
  expect(read("  $$ x $$\r\n\r\n\\[\r\nx+y=1\r\n\\]")).toEqual([
    canonical("x", true),
    canonical("x+y=1", true),
  ]);
  expect(read(raw`$a+\$b$`)).toEqual([raw`\(a+\$b\)`]);
  expect(read("$x_{max}$ and $x∈ℝ$ and (a_i+b_i)")).toEqual(
    ["x_{max}", "x∈ℝ", "a_i+b_i"].map((v) => canonical(v, false)),
  );
});

test("short equations, nested brackets, asymmetric TeX fences and Setext-like lines stay intact", () => {
  for (const body of [
    "m=0.",
    raw`\mathbf q = \log[X_i; X_j]`,
    raw`A = \left[ \log[x_i] + [X_i; X_j] \right]`,
    raw`\left. f(x) \right] = 2`,
    raw`\left[0,1\right) = I`,
    "f(x)\n=\n\\frac{1}{1+x^2}",
    "a_i\n\n-\n\nb_i\n=\n\\sqrt{c}",
  ]) {
    expect(read(`[ ${body} ].`)).toEqual([canonical(body, true)]);
    expect(read(`\\[${body}\\]`)).toEqual([canonical(body, true)]);
  }
  expect(read("(L_x,L_y), (T), (T>0), (1/L), (π)")).toEqual(
    ["L_x,L_y", "T", "T>0", "1/L", "π"].map((v) => canonical(v, false)),
  );
  expect(read("> \\[\n> x_i =\n> \\frac{1}{2}\n> \\]")).toEqual([
    canonical("x_i =\n\\frac{1}{2}", true),
  ]);
  expect(read("\\[\na_i\n> b_i\n\\]")).toEqual([canonical("a_i\n> b_i", true)]);
});

test("bare TeX uses original row separators, conjugates and text identifiers", () => {
  for (const body of [
    raw`T=e^\tau, \qquad \tau=\texttt{log_scale}.`,
    raw`z^*w+w^*z = \text{A&B}`,
    raw`\begin{aligned}x&=1\\ &+2\\y&=3\end{aligned}`,
    raw`\begin{alignedat}{2}a&=1 & b&=2\\c&=3 & d&=4\end{alignedat}`,
    ...[
      "matrix",
      "bmatrix",
      "pmatrix",
      "Bmatrix",
      "vmatrix",
      "Vmatrix",
      "smallmatrix",
    ].map((name) => `\\begin{${name}}g_1\\\\g_2\\\\g_3\\end{${name}}`),
  ]) {
    expect(read(`Intro\n\n${body}\n\nEnd`)).toEqual([canonical(body, true)]);
    const html = renderToString(prepare(body) ?? "", {
      displayMode: true,
      throwOnError: true,
      trust: false,
    });
    expect(html).toContain("<math");
    if (body.includes("matrix")) expect(html.match(/<mtr>/g)).toHaveLength(3);
  }
  expect(prepare(raw`\texttt{log_scale} + \text{x\_y}`)).toBe(
    raw`\texttt{log\_scale} + \text{x\_y}`,
  );
});

test("prose, money, shell, skills, versions and escaped delimiters remain text", () => {
  for (const text of [
    "$5 to $10, $5-$8, $2.50 and $19.99",
    "Price range: 5$-10$",
    "$HOME $PATH $MY_VAR $skill-name $review $HOME$",
    "echo $HOME/bin:$PATH, $(pwd), {foo: true}",
    "echo $x/$y, $a-$b.",
    "fn(T), title(id), (optional), (user_id), (1/2), (v2), (2026)",
    "if (x) { return x; }",
    "Обычный текст (пример) и цена $5.00 за 1 кг",
    raw`Use \frac{1}{x} for the answer x=1.`,
    raw`Баланс \alpha = 2 рубля`,
    raw`\$x\$ and \\(T\\) and \\[m=1\\]`,
    "[x=1] in prose",
    "[user_id=42]",
    "[Image #1] [File #2] [^1]",
  ])
    expect(formulas(text)).toEqual([]);
});

test("code, diff, links and plugin directives are opaque on either side", () => {
  for (const sample of [
    "\x60$x$\x60",
    "\x60\x60 a \x60$x$\x60 b \x60\x60",
    "\x60\x60\x60diff\n-$x$\n+$y$\n\x60\x60\x60",
    "> \x60\x60\x60js\n> $x$\n> \x60\x60\x60",
    "~~~tex\n$x$\n~~~",
    "    $x$",
    ">     $x$",
    "-     $x$",
    "[label $x$](https://example.test/abc_(x))",
    "![Title $x$](image.png)",
    "[$x$][r]\n\n[r]: https://example.test/",
    "<https://example.test/$x$>",
    "https://example.test/a_(b)$x$",
    "ftp://example.test/$a$",
    "file:///tmp/$a$",
    "mailto:user+$x$@example.test",
    "user+$x$@example.test",
    '::inline-vis{file="docs/$x$.md"}',
  ])
    expect(read(`${sample}\n\n$z$`)).toEqual([raw`\(z\)`]);
  expect(read("\x60\x60\x60latex\n$x$\n")).toEqual([]);
  expect(read("diff --git a/a b/a\n-$x$\n+$y$")).toEqual([]);
  expect(read("-$x$\n+$y$")).toEqual([]);
  expect(read("<https://example.test/>$z$")).toEqual([raw`\(z\)`]);
  expect(read("Prefix $a \x60code\x60 b$")).toEqual([]);
});

test("unfinished expressions stay literal until a closer arrives", () => {
  expect(formulas("\\(\\) \\[ \\]").map((part) => part.body)).toEqual(["", ""]);
  expect(read("\\[\na_i\n\n(T) + \\sqrt{x}")).toEqual([]);
  expect(read("$$\n\\begin{aligned}\n\n(T>0)")).toEqual([]);
  expect(read("$x + (T)")).toEqual([]);
  expect(read("$x+\\sqrt{a_b} and (T)")).toEqual([]);
  for (const [open, close] of [
    ["$", "$"],
    ["$$", "$$"],
    ["\\(", "\\)"],
    ["\\[", "\\]"],
  ]) {
    const prefix = `Start ${open}x_i + (T)`;
    expect(read(prefix)).toEqual([]);
    expect(read(prefix + close)).toHaveLength(1);
  }
});

test("dangerous commands and oversized work fail back to their exact source", () => {
  for (const source of [
    raw`\htmlClass{bad}{x}`,
    raw`\htmlStyle{color:red}{x}`,
    raw`\href{https://example.test}{go}`,
    raw`\url2`,
    raw`\includegraphics{https://example.test/a}`,
    raw`\url{https://example.test}`,
    raw`\input{foo}`,
    raw`\def\x{\x}\x`,
    raw`\gdef\a{x}`,
    raw`\newcommand{\a}{x}`,
    "a_{",
    `${"{".repeat(33)}x${"}".repeat(33)}`,
    "x".repeat(2049),
    "\\frac".repeat(161),
    "&".repeat(129),
  ])
    expect(prepare(source)).toBeUndefined();
  expect(formulas("$x$ ".repeat(1000))).toHaveLength(96);
  expect(read(`$$${"x".repeat(4096)}$$`)).toEqual([]);
  expect(formulas("\\(".repeat(80_000))).toEqual([]);
  expect(formulas(`${"[".repeat(262_144)}$x$`)).toEqual([]);
});

test("stream checkpoints match a fresh parse after appends, edits, fences and late link definitions", () => {
  const parse = streamingFormulas();
  const paragraph =
    "A $z_i$ and \x60$code$\x60. [Site](https://example.test/)\n\n";
  const long = `[$q$][r]\n\n${paragraph.repeat(50)}`;
  const prefix = `${long}\\[\na_i\n\n=\n\\frac{1}{a+b}\n`;
  const finished = `${prefix}\\]\n\n`;
  for (const text of [
    long,
    prefix,
    finished,
    `${finished}$x + (T)`,
    `${finished}$x + (T)$`,
    `${finished}[r]: https://example.test/\n`,
    `${finished}\x60\x60\x60diff\n-$x$\n+$y$`,
    finished + paragraph.repeat(65),
    finished.replace("$q$", "$t$"),
    "Corrected $x$",
    "",
  ])
    expect(parse(text)).toEqual(formulas(text));
  const independent = streamingFormulas();
  expect(independent("$z$")).toEqual(formulas("$z$"));
});

test("a stream cannot resume inside a fence, with or without earlier math", () => {
  for (const initial of ["", "Start $x$.\n\n"]) {
    const parse = streamingFormulas();
    const code = `${initial}\x60\x60\x60txt\n${"example\n\n".repeat(300)}`;
    const live = `${code}$opaque$\n$y$`;
    const finished = `${live}\n\x60\x60\x60\n\n$z$\n\n${"text\n\n".repeat(400)}`;
    for (const text of [code, live, finished, `${finished}$q$`, live, code])
      expect(parse(text)).toEqual(formulas(text));
  }
});
