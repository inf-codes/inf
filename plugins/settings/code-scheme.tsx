import { useTranslation } from "@inf.codes/i18n";
import {
  AgentCode,
  type CodeTheme,
  CodeThemeContext,
} from "@inf.codes/ui/agents/agent-code";
import { CircleHalf, Moon, Sun } from "@inf.codes/ui/components/icons";
import { SelectField } from "@inf.codes/ui/components/select";
import {
  createContext,
  type ReactNode,
  useContext,
  useId,
  useState,
} from "react";
import { useTheme } from "./theme";

type Scheme = "auto" | CodeTheme;
const schemes = [
  { value: "github-light-high-contrast", label: "GitHub Light HC", Icon: Sun },
  { value: "light-plus", label: "Light+", Icon: Sun },
  { value: "gruvbox-light-hard", label: "Gruvbox Light", Icon: Sun },
  { value: "github-dark-high-contrast", label: "GitHub Dark HC", Icon: Moon },
  { value: "dark-plus", label: "Dark+", Icon: Moon },
  { value: "dracula", label: "Dracula", Icon: Moon },
] as const satisfies readonly {
  value: CodeTheme;
  label: string;
  Icon: typeof Sun;
}[];

const preference = "inf.codes.codeScheme";
const Selection = createContext<{
  scheme: Scheme;
  select: (value: Scheme) => void;
} | null>(null);

function readScheme(): Scheme {
  try {
    const saved = window.localStorage.getItem(preference);
    return schemes.find(({ value }) => value === saved)?.value ?? "auto";
  } catch {
    return "auto";
  }
}

export function CodeSchemeProvider({ children }: { children: ReactNode }) {
  const [scheme, setScheme] = useState(readScheme);
  const mode = useTheme();
  const automatic =
    mode === "light"
      ? "github-light-high-contrast"
      : "github-dark-high-contrast";

  function select(value: Scheme) {
    setScheme(value);
    try {
      window.localStorage.setItem(preference, value);
    } catch {
      // Embedded WebViews may only support a session preference.
    }
  }

  return (
    <Selection value={{ scheme, select }}>
      <CodeThemeContext value={scheme === "auto" ? automatic : scheme}>
        {children}
      </CodeThemeContext>
    </Selection>
  );
}

const example = 'function greet(name: string) {\n  return "Hello, " + name;\n}';

export function CodeSchemePicker() {
  const { t } = useTranslation("settings");
  const selection = useContext(Selection);
  const label = useId();
  if (!selection) return null;
  return (
    <section className="@container min-w-0 space-y-3" aria-labelledby={label}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={label} className="ui-heading">
          {t("codeScheme")}
        </h3>
        <SelectField<Scheme>
          aria-labelledby={label}
          className="w-full @min-[23rem]:w-52"
          value={selection.scheme}
          onValueChange={selection.select}
          items={[
            {
              value: "auto",
              label: t("codeAuto"),
              icon: <CircleHalf aria-hidden="true" />,
            },
            ...schemes.map(({ value, label, Icon }) => ({
              value,
              label,
              icon: <Icon aria-hidden="true" />,
            })),
          ]}
        />
      </div>
      <AgentCode
        code={example}
        language="typescript"
        className="rounded-xl border bg-muted px-4 py-3 sm:text-[13px]"
      />
    </section>
  );
}
