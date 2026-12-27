import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { type ReactNode, useId } from "react";
import { Selection } from "./selection";

type Option<T> = { value: T; label: ReactNode; lang?: string };

export function Segmented<T extends string>({
  labelledBy,
  items,
  value,
  onValueChange,
}: {
  labelledBy: string;
  items: readonly Option<T>[];
  value: T;
  onValueChange: (value: T) => void;
}) {
  const group = useId();
  return (
    <RadioGroup
      aria-labelledby={labelledBy}
      value={value}
      onValueChange={onValueChange}
      className="ui-segments w-full @sm:w-auto"
    >
      {items.map((item) => (
        <Radio.Root
          className="ui-segment min-h-7 pointer-coarse:min-h-10"
          key={item.value}
          lang={item.lang}
          value={item.value}
        >
          {item.value === value && (
            <Selection group={group} className="ui-indicator" />
          )}
          {item.label}
        </Radio.Root>
      ))}
    </RadioGroup>
  );
}
