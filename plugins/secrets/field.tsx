import { useTranslation } from "@inf.codes/i18n";
import { Button } from "@inf.codes/ui/components/button";
import { Eye, EyeOff } from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import { useId, useState } from "react";

export interface Field {
  name: string;
  description: string | null;
}

export function validValue(value: string) {
  const maxBytes = 16 * 1024;
  if (!value || value.length > maxBytes) return false;
  for (const c of value) {
    if ((c < " " && c !== "\t") || (c >= "\x7f" && c <= "\x9f")) return false;
  }
  return new TextEncoder().encode(value).length <= maxBytes;
}

// Keep the value in the input only. Revealing one field never unmasks another.
export function SecretField({
  field,
  index,
  invalid,
}: {
  field: Field;
  index: number;
  invalid: () => void;
}) {
  const { t } = useTranslation("secrets");
  const [visible, setVisible] = useState(false);
  const id = useId();
  const descriptionId = `${id}-description`;
  const { name, description } = field;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Label
        htmlFor={id}
        dir="ltr"
        className="font-mono text-xs leading-4 [overflow-wrap:anywhere]"
      >
        {name}
      </Label>
      {description && (
        <span id={descriptionId} dir="auto" className="text-muted-foreground">
          {description}
        </span>
      )}
      <div className="relative mt-auto">
        <Input
          id={id}
          name={`field-${index}`}
          type={visible ? "text" : "password"}
          className="h-10 pe-11 font-mono md:pointer-fine:h-8 md:pointer-fine:pe-9"
          dir="ltr"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          data-1p-ignore=""
          data-lpignore="true"
          aria-describedby={description ? descriptionId : undefined}
          required
          onPaste={(event) => {
            // A single-line input silently strips CR/LF before the submit event.
            if (!validValue(event.clipboardData.getData("text"))) {
              event.preventDefault();
              invalid();
            }
          }}
          onDrop={(event) => event.preventDefault()}
        />
        <Button
          className="absolute inset-y-0 end-0 size-10 text-muted-foreground md:pointer-fine:size-8"
          variant="ghost"
          size="icon"
          type="button"
          aria-controls={id}
          aria-label={t(visible ? "hide" : "show", { name })}
          onClick={() => setVisible((v) => !v)}
        >
          {visible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
        </Button>
      </div>
    </div>
  );
}
