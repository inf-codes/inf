import { ContextMeter } from "@inf.codes/ui/agents/context-meter";
import { Button } from "@inf.codes/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@inf.codes/ui/components/dropdown-menu";
import {
  Check,
  ChevronDown,
  Copy,
  Folder,
  Gauge,
  Laptop,
  MonitorOff,
  Plus,
  Server,
} from "@inf.codes/ui/components/icons";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@inf.codes/ui/components/popover";
import { SelectField } from "@inf.codes/ui/components/select";
import { StatusDot } from "@inf.codes/ui/components/status-dot";
import {
  type Network,
  type Selection,
  useCore,
  useI18n,
} from "@inf.codes/ui-runtime";
import { useEffect, useRef, useState } from "react";
import { useDeviceNames } from "../../packages/ui-runtime/src/device-names";
import { NewWorktree } from "./worktree";

function localLabel(id: string | undefined, fallback: string) {
  return id && !/^[0-9a-f-]{36}$/i.test(id) ? id : fallback;
}
export function useDevice() {
  const { t: tr } = useI18n("ui");
  const { selected, state } = useCore();
  const names = useDeviceNames();
  return (
    names.get(selected ?? state?.identity.deviceId ?? "") ??
    selected ??
    localLabel(state?.identity.deviceId, tr("This computer"))
  );
}

function machineIcon(name: string, available: boolean) {
  const Machine = !available
    ? MonitorOff
    : /server/i.test(name)
      ? Server
      : Laptop;
  return (
    <span
      aria-hidden="true"
      data-device-status={available ? "online" : "offline"}
      className="relative inline-flex size-3.5 shrink-0 items-center justify-center"
    >
      <Machine className="size-3.5" />
      <span
        className={`absolute -right-0.5 bottom-0 flex size-1.5 items-center justify-center rounded-full ring-1 ring-background ${available ? "bg-card text-foreground" : "bg-background text-muted-foreground"}`}
      >
        <StatusDot active={available} />
      </span>
    </span>
  );
}

function Computer({
  selection,
  disabled,
}: {
  selection: Selection;
  disabled: boolean;
}) {
  const { t: tr } = useI18n("ui");
  const { local, error, selected } = useCore();
  const device = useDevice();
  const names = useDeviceNames();
  const description = tr(error ? "{device} offline" : "{device} online", {
    device,
  });
  const [network, setNetwork] = useState<Network>();
  const fresh = !!selection.draft;
  useEffect(() => {
    if (!fresh) return;
    let active = true;
    async function read() {
      try {
        const next = await local<Network>("network.list", {});
        if (active && Array.isArray(next?.peers)) setNetwork(next);
      } catch {
        if (active) setNetwork(undefined);
      }
    }
    void read();
    const timer = setInterval(() => void read(), 8000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [fresh, local]);

  if (!fresh)
    return (
      <Button
        type="button"
        variant="ghost"
        title={description}
        aria-label={tr("Switch computer · {device}", { device })}
        className="inline-flex h-[30px] min-w-0 max-w-[45%] items-center gap-1 px-1.5 text-[length:inherit] font-normal text-muted-foreground"
        onClick={() => window.dispatchEvent(new CustomEvent("inf:devices"))}
      >
        {machineIcon(device, !error)}
        <span className="sr-only">{description}</span>
        <span className="truncate" aria-hidden="true">
          {device}
        </span>
      </Button>
    );
  const items = (network?.peers ?? [])
    .filter((p) => p.role === "node")
    .map((p) => ({
      value: p.deviceId,
      label: names.get(p.deviceId) ?? p.deviceId,
      icon: machineIcon(p.deviceId, p.online),
      disabled: !p.online,
    }));
  if (!network?.mobile)
    items.unshift({
      value: "",
      label:
        names.get(network?.deviceId ?? "") ??
        localLabel(network?.deviceId, tr("This computer")),
      icon: machineIcon("local", true),
      disabled: false,
    });
  if (selected && !items.some((item) => item.value === selected))
    items.unshift({
      value: selected,
      label: device,
      icon: machineIcon(device, !error),
      disabled: !!error,
    });
  return (
    <SelectField
      variant="ghost"
      size="sm"
      aria-label={tr("Computer · {description}", { description })}
      title={description}
      className="h-[30px] max-w-[45%] gap-1 px-1.5 text-[length:inherit] font-normal text-muted-foreground [&_[data-slot=select-icon]]:size-3"
      disabled={disabled || !items.length}
      value={selected ?? ""}
      items={items}
      onValueChange={(target) => selection.newChat?.(undefined, target || null)}
    />
  );
}

const itemStyle =
  "min-h-10 gap-2 pl-2 text-(length:--text-ui) md:pointer-fine:min-h-8";

function FolderPath({ path }: { path: string }) {
  const { t: tr } = useI18n("ui");
  const value = useRef<HTMLElement>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  const label = copied ? tr("Path copied") : tr("Copy path");
  return (
    <div className="flex min-w-0 items-center gap-2 border-t pt-2.5">
      <code
        ref={value}
        dir="ltr"
        className="max-h-[36dvh] min-w-0 flex-1 overflow-y-auto overscroll-contain text-xs leading-[18px] whitespace-pre-wrap select-text [overflow-wrap:anywhere]"
      >
        {path}
      </code>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        title={label}
        aria-label={label}
        className="size-8 text-muted-foreground pointer-coarse:size-10"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(path);
            setCopied(true);
          } catch {
            if (value.current)
              window.getSelection()?.selectAllChildren(value.current);
          }
        }}
      >
        {copied ? <Check /> : <Copy />}
      </Button>
    </div>
  );
}

export function Destination({
  selection,
  openWorktree,
  disabled = false,
}: {
  selection: Selection;
  openWorktree?: (workspaceId: string) => void;
  disabled?: boolean;
}) {
  const { t: tr } = useI18n("ui");
  const { state, selected, error } = useCore();
  const device = useDevice();
  const editable = !!selection.draft;
  const workspace = selection.workspace;
  const project = selection.project;
  const name =
    project && workspace && workspace.path !== project.path
      ? `${project.name} · ${workspace.path.split(/[\\/]/).at(-1)}`
      : (project?.name ?? tr(workspace ? "Project unavailable" : "No project"));
  const title = editable
    ? tr("Choose a project on {device}. Current selection is {name}", {
        device,
        name,
      })
    : tr("Working folder · {name} · {device}", { name, device });
  const button = (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      className="h-[30px] min-w-0 max-w-[50%] shrink gap-1 px-1.5 text-[length:inherit] font-normal text-muted-foreground"
      title={title}
      aria-label={title}
    >
      <Folder aria-hidden className="size-3.5 shrink-0" />
      <span className="truncate">{name}</span>
      {editable && <ChevronDown className="size-3 shrink-0" aria-hidden />}
    </Button>
  );
  return (
    <>
      <Computer selection={selection} disabled={disabled} />
      {editable ? (
        <DropdownMenu>
          <DropdownMenuTrigger
            disabled={disabled || !selection.newChat}
            render={button}
          />
          <DropdownMenuContent
            side="top"
            align="start"
            sideOffset={8}
            className="w-[min(21rem,calc(100vw-1rem))] max-h-[min(70dvh,var(--available-height))] overscroll-contain [overflow-anchor:none]"
          >
            <DropdownMenuGroup>
              <DropdownMenuLabel className="truncate px-2 py-1.5">
                {tr("Projects ·")} {device}
              </DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={workspace?.id ?? ""}
                onValueChange={(id) => selection.newChat?.(id || undefined)}
              >
                <DropdownMenuRadioItem
                  value=""
                  closeOnClick
                  className={itemStyle}
                  disabled={!!error}
                >
                  {tr("No project")}
                </DropdownMenuRadioItem>
                {state?.workspaces.map((ws) => {
                  const label =
                    state.projects.find((p) => p.id === ws.projectId)?.name ??
                    ws.path;
                  return (
                    <DropdownMenuRadioItem
                      value={ws.id}
                      key={ws.id}
                      label={label}
                      closeOnClick
                      className={itemStyle}
                      disabled={!!error}
                    >
                      <span className="block min-w-0 flex-1">
                        <span className="block truncate">{label}</span>
                        <span
                          dir="ltr"
                          className="block text-xs leading-4 text-muted-foreground whitespace-pre-wrap [overflow-wrap:anywhere]"
                        >
                          {ws.path}
                        </span>
                      </span>
                    </DropdownMenuRadioItem>
                  );
                })}
              </DropdownMenuRadioGroup>
              {error && (
                <p
                  role="alert"
                  className="px-2 py-1 text-xs text-muted-foreground"
                >
                  {device} {tr("is offline.")}
                </p>
              )}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className={itemStyle}
              disabled={!!error}
              onClick={selection.openRepository}
            >
              <Plus aria-hidden />
              {tr("Add project")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <Popover>
          <PopoverTrigger render={button} />
          <PopoverContent
            side="top"
            align="start"
            sideOffset={8}
            collisionPadding={12}
            className="w-[min(24rem,calc(100vw-1.5rem))] gap-2.5 rounded-xl border-border p-3.5 [overflow-wrap:anywhere]"
          >
            <div className="flex min-w-0 items-center gap-2">
              <Folder
                aria-hidden
                className="size-4 shrink-0 text-muted-foreground"
              />
              <PopoverTitle
                className="min-w-0 truncate text-[13px]"
                title={name}
              >
                {name}
              </PopoverTitle>
              <span className="ms-auto flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                <Laptop aria-hidden className="size-3.5 shrink-0" />
                <span className="truncate">
                  <span className="sr-only">{tr("Working folder on")} </span>
                  {device}
                </span>
              </span>
            </div>
            {workspace?.path ? (
              <FolderPath key={workspace.path} path={workspace.path} />
            ) : (
              <p className="text-xs text-muted-foreground">
                {tr("This chat has no project.")}
              </p>
            )}
          </PopoverContent>
        </Popover>
      )}
      {editable &&
        project?.canCreateWorktree &&
        selection.newChat &&
        openWorktree && (
          <NewWorktree
            key={JSON.stringify([
              selected,
              state?.identity.nodeId,
              project.id,
              workspace?.id,
            ])}
            project={project}
            device={device}
            disabled={disabled || !!error}
            onCreated={openWorktree}
          />
        )}
    </>
  );
}

export function Usage({
  used,
  limit,
  inline,
}: {
  used: number;
  limit: number;
  inline?: boolean;
}) {
  const { t: tr, locale } = useI18n("ui");
  if (!Number.isFinite(used) || used < 0) return null;
  const { format } = new Intl.NumberFormat(locale);
  const tokens = tr("Context · {value} tokens", { value: format(used) });
  return (
    <div
      data-slot="context-meter"
      data-context-meter=""
      className="flex shrink-0 items-center [&_ul]:mb-0 [&_ul]:list-none [&_ul]:px-0"
    >
      {limit > 0 ? (
        <ContextMeter
          ringOnly={!inline}
          formatTokens={format}
          className="@max-[27rem]/editor:static"
          align="end"
          side="top"
          labels={{
            trigger: tr("{percent}% context used"),
            warning: tr("The context window is nearly full."),
          }}
          limit={limit}
          segments={[{ key: "used", label: tr("Context used"), tokens: used }]}
        />
      ) : (
        <Popover>
          <PopoverTrigger
            render={
              <Button
                type="button"
                aria-label={tokens}
                title={tokens}
                size="icon"
                variant="ghost"
                className="rounded-full text-muted-foreground"
              >
                <Gauge className="size-4" aria-hidden="true" />
              </Button>
            }
          />
          <PopoverContent side="top" align="end" className="w-fit p-3">
            <PopoverTitle className="text-xs tabular-nums">
              {tokens}
            </PopoverTitle>
          </PopoverContent>
        </Popover>
      )}
    </div>
  );
}
