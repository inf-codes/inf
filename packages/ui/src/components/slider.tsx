import { Slider as SliderPrimitive } from "@base-ui/react/slider";
import { cn } from "cn";

interface StepSliderProps {
  "aria-label": string;
  steps: readonly string[];
  value: number;
  onValueChange: (value: number) => void;
  className?: string;
  disabled?: boolean;
}

// One thumb, one stop per label. Base UI retains the native range input,
// including keyboard navigation, pointer capture, and touch arbitration.
export function StepSlider({
  "aria-label": label,
  steps,
  value,
  onValueChange,
  className,
  disabled,
}: StepSliderProps) {
  if (steps.length < 2) return null;
  return (
    <SliderPrimitive.Root
      data-slot="slider"
      className={cn(
        "relative flex min-w-0 items-center select-none data-disabled:opacity-50",
        className,
      )}
      min={0}
      max={steps.length - 1}
      value={value}
      step={1}
      disabled={disabled}
      onValueChange={onValueChange}
    >
      <SliderPrimitive.Control
        data-slot="slider-control"
        className="relative mx-3 flex h-9 w-full touch-none cursor-pointer items-center before:absolute before:-inset-x-3 before:h-4 before:rounded-full before:bg-foreground/15 pointer-coarse:h-11"
      >
        <SliderPrimitive.Track
          data-slot="slider-track"
          className="relative h-4 w-full"
        >
          <SliderPrimitive.Indicator
            data-slot="slider-range"
            className="relative h-full transition-[width] duration-100 ease-out motion-reduce:transition-none before:absolute before:inset-y-0 before:-left-3 before:right-0 before:rounded-l-full before:bg-foreground/85"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 -inset-x-0.5 flex items-center justify-between"
          >
            {steps.map((step, index) => (
              <span
                key={step}
                title={step}
                className={cn(
                  "size-1 rounded-full",
                  index < value ? "bg-background/65" : "bg-foreground/45",
                )}
              />
            ))}
          </span>
        </SliderPrimitive.Track>
        <SliderPrimitive.Thumb
          data-slot="slider-thumb"
          getAriaLabel={() => label}
          getAriaValueText={(_, index) => steps[index]}
          className="block size-6 rounded-full border border-foreground/50 bg-background shadow-sm outline-none transition-[left,right,inset-inline-start] duration-100 ease-out motion-reduce:transition-none has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring/50"
        />
      </SliderPrimitive.Control>
    </SliderPrimitive.Root>
  );
}
