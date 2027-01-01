import { Select as SelectPrimitive } from "@base-ui/react/select";
import { cn } from "cn";
import type * as React from "react";
import { memo, useLayoutEffect, useRef } from "react";
import { Check, ChevronDown, ChevronUp } from "./icons";
import { MenuHighlights, menuPanelClass, renderMenuPanel } from "./menu-motion";
import { MenuRows, menuWindowThreshold, useMenuTypeahead } from "./menu-rows";

const Select = SelectPrimitive.Root;

function SelectGroup({ className, ...props }: SelectPrimitive.Group.Props) {
  return (
    <SelectPrimitive.Group
      data-slot="select-group"
      className={cn("scroll-my-1", className)}
      {...props}
    />
  );
}

function SelectValue({ className, ...props }: SelectPrimitive.Value.Props) {
  return (
    <SelectPrimitive.Value
      data-slot="select-value"
      className={cn(
        "flex min-w-0 flex-1 items-center gap-1.5 truncate text-left",
        className,
      )}
      {...props}
    />
  );
}

function SelectTrigger({
  className,
  size = "default",
  variant = "default",
  children,
  ...props
}: SelectPrimitive.Trigger.Props & {
  size?: "sm" | "default";
  variant?: "default" | "ghost";
}) {
  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      data-size={size}
      data-variant={variant}
      className={cn(
        "inline-flex w-fit min-w-0 max-w-full items-center justify-between gap-1.5 rounded-lg border bg-background pr-2 pl-2.5 text-(length:--text-ui) whitespace-nowrap transition-colors outline-none select-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 data-placeholder:text-muted-foreground dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        variant === "ghost"
          ? "border-transparent bg-transparent hover:bg-foreground/[0.065] hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground"
          : "border-input hover:bg-muted",
        size === "sm"
          ? "h-7 rounded-md px-2 text-(length:--text-ui) pointer-coarse:min-h-10"
          : "h-8 pointer-coarse:min-h-10",
        className,
      )}
      {...props}
    >
      {children}
      <SelectPrimitive.Icon
        data-slot="select-icon"
        render={
          <ChevronDown
            aria-hidden="true"
            className="size-4 text-muted-foreground motion-safe:transition-transform in-aria-expanded:rotate-180"
          />
        }
      />
    </SelectPrimitive.Trigger>
  );
}

function SelectContent({
  className,
  children,
  side = "bottom",
  sideOffset = 4,
  align = "start",
  alignOffset = 0,
  alignItemWithTrigger = false,
  ...props
}: SelectPrimitive.Popup.Props &
  Pick<
    SelectPrimitive.Positioner.Props,
    "align" | "alignOffset" | "side" | "sideOffset" | "alignItemWithTrigger"
  >) {
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Positioner
        data-slot="select-positioner"
        side={side}
        sideOffset={sideOffset}
        align={align}
        alignOffset={alignOffset}
        alignItemWithTrigger={alignItemWithTrigger}
        collisionPadding={8}
        className="isolate z-[70]"
      >
        <SelectPrimitive.Popup
          render={renderMenuPanel}
          data-slot="select-content"
          data-align-trigger={alignItemWithTrigger}
          className={cn(
            menuPanelClass,
            "relative isolate max-h-[min(22rem,var(--available-height))] w-max min-w-[min(max(var(--anchor-width),9rem),var(--available-width))] max-w-[min(max(24rem,var(--anchor-width)),var(--available-width))] origin-(--transform-origin) overflow-hidden",
            className,
          )}
          {...props}
        >
          <SelectScrollUpButton />
          <SelectPrimitive.List
            render={<MenuHighlights />}
            data-slot="select-list"
            className="max-h-[inherit] scroll-py-6 overflow-x-hidden overflow-y-auto overscroll-contain p-2 has-[[data-virtual-row]]:[overflow-anchor:none]"
          >
            {children}
          </SelectPrimitive.List>
          <SelectScrollDownButton />
        </SelectPrimitive.Popup>
      </SelectPrimitive.Positioner>
    </SelectPrimitive.Portal>
  );
}

function SelectLabel({
  className,
  ...props
}: SelectPrimitive.GroupLabel.Props) {
  return (
    <SelectPrimitive.GroupLabel
      data-slot="select-label"
      className={cn("px-1.5 py-1 text-xs text-muted-foreground", className)}
      {...props}
    />
  );
}

function SelectItem({
  className,
  children,
  ...props
}: SelectPrimitive.Item.Props) {
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      className={cn(
        "relative isolate flex min-h-8 w-full cursor-default items-center gap-1.5 rounded-lg py-1 pr-8 pl-1.5 text-(length:--text-ui) outline-hidden select-none data-highlighted:not-data-[virtual-row]:text-accent-foreground data-[virtual-row]:focus:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 pointer-coarse:min-h-10 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    >
      <SelectPrimitive.ItemText className="flex min-w-0 flex-1 items-center gap-2 [overflow-wrap:anywhere]">
        {children}
      </SelectPrimitive.ItemText>
      <SelectPrimitive.ItemIndicator
        render={
          <span className="pointer-events-none absolute right-2 flex size-4 items-center justify-center" />
        }
      >
        <Check aria-hidden="true" className="size-3.5" />
      </SelectPrimitive.ItemIndicator>
    </SelectPrimitive.Item>
  );
}

function SelectSeparator({
  className,
  ...props
}: SelectPrimitive.Separator.Props) {
  return (
    <SelectPrimitive.Separator
      data-slot="select-separator"
      className={cn("pointer-events-none -mx-1 my-1 h-px bg-border", className)}
      {...props}
    />
  );
}

function SelectScrollUpButton({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.ScrollUpArrow>) {
  return (
    <SelectPrimitive.ScrollUpArrow
      data-slot="select-scroll-up-button"
      className={cn(
        "top-0 z-10 flex w-full cursor-default items-center justify-center bg-background py-1 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    >
      <ChevronUp aria-hidden="true" className="size-4 text-muted-foreground" />
    </SelectPrimitive.ScrollUpArrow>
  );
}

function SelectScrollDownButton({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.ScrollDownArrow>) {
  return (
    <SelectPrimitive.ScrollDownArrow
      data-slot="select-scroll-down-button"
      className={cn(
        "bottom-0 z-10 flex w-full cursor-default items-center justify-center bg-background py-1 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    >
      <ChevronDown
        aria-hidden="true"
        className="size-4 text-muted-foreground"
      />
    </SelectPrimitive.ScrollDownArrow>
  );
}

type SelectOption<Value extends string> = {
  value: Value;
  label: string;
  icon?: React.ReactNode;
  lang?: string;
  disabled?: boolean;
};

// Keep the popup's intrinsic width stable as different labels scroll into view.
// Measure only text, and let the usual padding, icon and popup limits apply.
function OptionWidth({ items }: { items: readonly SelectOption<string>[] }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const context = document.createElement("canvas").getContext("2d");
    if (!context) return;
    context.font = getComputedStyle(node).font;
    let width = 0;
    for (const { label } of items)
      width = Math.max(width, context.measureText(label).width);
    node.style.width = `${width}px`;
  }, [items]);
  return (
    <div
      aria-hidden="true"
      className="flex h-0 gap-2 overflow-hidden pr-8 pl-1.5 text-(length:--text-ui)"
    >
      {items[0]?.icon && <span className="w-4" />}
      <span ref={ref} />
    </div>
  );
}

type OptionsProps = {
  items: readonly SelectOption<string>[];
  selected?: string;
  windowed: boolean;
};

// A new snapshot can contain the same project options. Avoid measuring all
// their labels and re-registering the visible items on each unrelated update.
const Options = memo(
  function Options({ items, selected, windowed }: OptionsProps) {
    return (
      <>
        {windowed && <OptionWidth items={items} />}
        <MenuRows
          enabled={windowed}
          items={items}
          id="value"
          selected={selected}
          label={(item) => (item.disabled ? undefined : item.label)}
          estimate={32}
        >
          {({ value, disabled, label, icon, lang }, row) => (
            <SelectItem
              key={value}
              value={value}
              disabled={disabled}
              label={label}
              lang={lang}
              {...row}
            >
              {icon}
              <span className="min-w-0">{label}</span>
            </SelectItem>
          )}
        </MenuRows>
      </>
    );
  },
  (a, b) =>
    a.windowed === b.windowed &&
    a.selected === b.selected &&
    (a.items === b.items ||
      (a.windowed &&
        a.items.length === b.items.length &&
        a.items.every((item, index) => {
          const next = b.items[index];
          return (
            item.value === next.value &&
            item.label === next.label &&
            item.lang === next.lang &&
            item.icon === next.icon &&
            item.disabled === next.disabled
          );
        }))),
);

type SelectFieldProps<Value extends string> = Omit<
  React.ComponentProps<typeof SelectTrigger>,
  | "children"
  | "value"
  | "defaultValue"
  | "onChange"
  | "onValueChange"
  | "placeholder"
> & {
  items: readonly SelectOption<Value>[];
  value: Value | null;
  onValueChange: (value: Value) => void;
  placeholder?: string;
  virtualized?: boolean;
};

function SelectField<Value extends string>({
  value,
  items,
  onValueChange,
  placeholder,
  disabled,
  virtualized = false,
  ...props
}: SelectFieldProps<Value>) {
  const selectedIndex = items.findIndex((item) => item.value === value);
  const selected = items[selectedIndex];
  const { typeahead, reset } = useMenuTypeahead();
  const windowed = virtualized && items.length > menuWindowThreshold;
  return (
    <Select<Value>
      items={items}
      value={selected?.value ?? null}
      disabled={disabled}
      onValueChange={(next) => {
        if (next !== null) onValueChange(next);
      }}
    >
      <SelectTrigger
        {...props}
        onBlur={(event) => {
          reset();
          props.onBlur?.(event);
        }}
        onKeyDownCapture={
          windowed
            ? (event) => {
                props.onKeyDownCapture?.(event);
                if (event.defaultPrevented || disabled) return;
                const index = typeahead(
                  event.nativeEvent,
                  selectedIndex,
                  items.length,
                  (i) => (items[i].disabled ? undefined : items[i].label),
                );
                if (index === undefined) return;
                event.preventDefault();
                event.stopPropagation();
                if (index >= 0) onValueChange(items[index].value);
              }
            : props.onKeyDownCapture
        }
      >
        <SelectValue placeholder={placeholder ?? props["aria-label"]}>
          {selected && (
            <>
              {selected.icon}
              <span
                data-slot="select-label"
                lang={selected.lang}
                className="truncate"
              >
                {selected.label}
              </span>
            </>
          )}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        <Options items={items} selected={selected?.value} windowed={windowed} />
      </SelectContent>
    </Select>
  );
}

export {
  Select,
  SelectContent,
  SelectField,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectScrollDownButton,
  SelectScrollUpButton,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
};
