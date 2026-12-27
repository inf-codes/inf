import { useTranslation } from "@inf.codes/i18n";
import type { Dispatch } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@inf.codes/ui/components/dialog";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import { Check, PencilLine, RotateCcw } from "lucide-react";
import { useId, useRef, useState } from "react";
import {
  type DeviceDisplay,
  type IconName,
  iconNames,
  icons,
  validName,
} from "./display";

interface Props {
  device: DeviceDisplay;
  target: string;
  action: "profile" | "phoneProfile" | "ownPhone";
  dispatch: Dispatch;
  online: boolean;
}

export function EditDevice({
  device,
  target,
  action,
  dispatch,
  online,
}: Props) {
  const { t } = useTranslation("devices");
  const uid = useId();
  const field = useRef<HTMLInputElement>(null);
  const saving = useRef(false);
  const [original, setOriginal] = useState<DeviceDisplay>();
  const [name, setName] = useState("");
  const [icon, setIcon] = useState<IconName>(device.fallback);
  const [status, setStatus] = useState<
    "saving" | "invalidName" | "failedSave" | "unknown"
  >();
  const changed =
    original &&
    (device.name !== original.name || device.icon !== original.icon);
  const pending = status === "saving";
  const issue = !online
    ? "disconnected"
    : status === "unknown"
      ? status
      : changed && !pending
        ? "changed"
        : status;
  const locked = !online || pending || !!changed || status === "unknown";
  const Icon = icons[icon];

  async function save() {
    if (saving.current || locked) return;
    if (!validName(name)) {
      setStatus("invalidName");
      field.current?.focus();
      return;
    }
    saving.current = true;
    setStatus("saving");
    const profile = {
      name: name.trim(),
      icon: icon === device.fallback ? null : icon,
    };
    try {
      await dispatch(target, {
        plugin: "devices",
        action,
        payload:
          action === "phoneProfile" ? { id: device.id, profile } : profile,
      });
      setOriginal(undefined);
      setStatus(undefined);
    } catch (reason) {
      const error = reason instanceof Error ? reason.message : reason;
      setStatus(error === "outcome_unknown" ? "unknown" : "failedSave");
    } finally {
      saving.current = false;
    }
  }

  return (
    <Dialog
      open={!!original}
      onOpenChange={(open) => {
        if (saving.current) return;
        setStatus(undefined);
        setOriginal(open ? device : undefined);
        if (open) {
          setName(device.name);
          setIcon(device.icon);
        }
      }}
    >
      <DialogTrigger
        render={
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-10 text-muted-foreground md:pointer-fine:size-8"
            title={t("editTitle")}
            aria-label={t("edit", { device: device.fullName })}
            disabled={!online}
          />
        }
      >
        <PencilLine aria-hidden="true" />
      </DialogTrigger>
      <DialogContent
        closeLabel={t("close")}
        initialFocus={field}
        className="max-h-[calc(100dvh-2rem)] grid-cols-1 gap-5 overflow-y-auto overscroll-contain motion-reduce:animate-none"
      >
        <DialogHeader className="flex-row items-center gap-3 pr-7">
          <div className="grid size-11 shrink-0 place-items-center rounded-xl border bg-muted">
            <Icon className="size-[22px]" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <DialogTitle className="leading-snug">{t("editTitle")}</DialogTitle>
            <DialogDescription className="mt-1 truncate text-xs" dir="ltr">
              {device.id}
            </DialogDescription>
          </div>
        </DialogHeader>
        <form
          className="grid min-w-0 gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <div className="grid gap-2">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor={uid}>{t("name")}</Label>
              <span
                aria-hidden="true"
                className="text-xs tabular-nums text-muted-foreground"
              >
                {Array.from(name.trim()).length}/48
              </span>
            </div>
            <Input
              ref={field}
              id={uid}
              name="deviceName"
              dir="auto"
              autoComplete="off"
              className="h-10 text-base sm:h-9 sm:text-sm"
              placeholder={device.id}
              value={name}
              readOnly={locked}
              aria-invalid={status === "invalidName"}
              aria-describedby={
                status === "invalidName" ? `${uid}-error` : undefined
              }
              onChange={(event) => {
                setName(event.target.value);
                setStatus(undefined);
              }}
            />
          </div>
          <fieldset disabled={locked} className="min-w-0">
            <legend className="mb-2 flex w-full items-center justify-between gap-2 text-sm font-medium">
              {t("icon")}
              <span className="text-xs font-normal text-muted-foreground">
                {t(`icons.${icon}`)}
              </span>
            </legend>
            <div className="grid grid-cols-4 gap-1.5 min-[380px]:grid-cols-6">
              {iconNames.map((key) => {
                const Choice = icons[key];
                const label = t(`icons.${key}`);
                return (
                  <label
                    key={key}
                    className="relative cursor-pointer"
                    title={label}
                  >
                    <input
                      type="radio"
                      name={`${uid}-icon`}
                      value={key}
                      className="peer sr-only"
                      checked={icon === key}
                      onChange={() => setIcon(key)}
                    />
                    <span className="sr-only">{label}</span>
                    <span className="relative grid h-11 place-items-center rounded-lg border border-border text-muted-foreground hover:bg-muted peer-checked:border-foreground peer-checked:bg-accent peer-checked:text-foreground peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-foreground">
                      <Choice className="size-[19px]" aria-hidden="true" />
                      {icon === key && (
                        <Check
                          className="absolute top-0.5 right-0.5 size-2.5"
                          strokeWidth={3}
                          aria-hidden="true"
                        />
                      )}
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>
          <p
            id={`${uid}-error`}
            role="status"
            className="text-sm text-destructive empty:hidden"
          >
            {issue && issue !== "saving" && t(issue)}
          </p>
          <DialogFooter className="flex-row flex-wrap items-center justify-end">
            <Button
              type="button"
              variant="ghost"
              className="mr-auto min-h-10 px-1.5 max-[360px]:w-10 sm:min-h-8"
              title={t("reset")}
              disabled={locked}
              onClick={() => {
                setName("");
                setIcon(device.fallback);
                setStatus(undefined);
              }}
            >
              <RotateCcw aria-hidden="true" />
              <span className="max-[360px]:sr-only">{t("reset")}</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              className="min-h-10 sm:min-h-8"
              disabled={pending}
              onClick={() => setOriginal(undefined)}
            >
              {t("cancel")}
            </Button>
            <Button
              type="submit"
              className="min-h-10 sm:min-h-8"
              disabled={locked}
            >
              {t(pending ? "saving" : "save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
