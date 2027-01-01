import branch from "@iconify-icons/ph/git-branch";
import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@inf.codes/ui/components/dialog";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import {
  errorMessage,
  Icon,
  type Project,
  useCore,
  useI18n,
  type Workspace,
} from "@inf.codes/ui-runtime";
import { useEffect, useId, useRef, useState } from "react";

const slugPattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function NewWorktree({
  project,
  device,
  disabled,
  onCreated,
}: {
  project: Project;
  device: string;
  disabled: boolean;
  onCreated: (workspaceId: string) => void;
}) {
  const { t: tr } = useI18n("ui");
  const { plugin, state, error } = useCore();
  const field = useId();
  const [open, setOpen] = useState(false);
  const [slug, setSlug] = useState("");
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState("");
  const [created, setCreated] = useState<Workspace>();
  const sent = useRef(false);
  const valid = slugPattern.test(slug);
  const suffix = valid ? slug : "feature-name";
  const path = `${project.path}-${suffix}`;

  async function create() {
    if (disabled || !valid || sent.current) return;
    sent.current = true;
    setPending(true);
    setProblem("");
    try {
      const workspace = await plugin<Workspace>(
        "inf.projects",
        "createWorktree",
        {
          projectId: project.id,
          slug,
        },
      );
      if (workspace.projectId !== project.id || workspace.path !== path)
        throw Error(
          tr("The new worktree did not match the requested destination."),
        );
      setCreated(workspace);
    } catch (reason) {
      setProblem(errorMessage(reason));
      sent.current = false;
    } finally {
      setPending(false);
    }
  }

  // The host refreshes the snapshot after creating a workspace. Wait until it
  // is selectable here. Changing nodes or drafts unmounts this dialog.
  useEffect(() => {
    if (!created || !open || error || !sent.current) return;
    if (
      !state?.workspaces.some(
        (ws) => ws.id === created.id && ws.projectId === project.id,
      )
    )
      return;
    sent.current = false;
    setOpen(false);
    onCreated(created.id);
  }, [created, open, onCreated, state, project.id, error]);

  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (pending) return;
        if (value) {
          setSlug("");
          setProblem("");
          setCreated(undefined);
          sent.current = false;
        }
        setOpen(value);
      }}
    >
      <DialogTrigger
        disabled={disabled}
        render={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-[30px] shrink-0 gap-1 px-1.5 text-[length:inherit] font-normal text-muted-foreground"
          />
        }
      >
        <Icon glyph={branch} size={14} />
        {tr("New worktree")}
      </DialogTrigger>
      <DialogContent
        showCloseButton={!pending}
        className="grid-cols-[minmax(0,1fr)] sm:max-w-md"
      >
        <DialogHeader className="pr-7">
          <DialogTitle>{tr("New worktree")}</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {tr("Create a branch from the latest commit in")}{" "}
            <strong>{project.name}</strong> {tr("on")} <strong>{device}</strong>
            .
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid min-w-0 gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            void create();
          }}
        >
          <div className="grid min-w-0 gap-2">
            <Label htmlFor={field}>{tr("Worktree name")}</Label>
            <Input
              id={field}
              placeholder="feature-name"
              maxLength={63}
              value={slug}
              disabled={pending || !!created}
              aria-invalid={!!slug && !valid}
              aria-describedby={`${field}-help`}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              dir="ltr"
              onChange={(event) => {
                setSlug(event.currentTarget.value);
                setProblem("");
              }}
            />
            <p
              id={`${field}-help`}
              className={`text-xs ${slug && !valid ? "text-destructive" : "text-muted-foreground"}`}
            >
              {tr("Use lowercase letters, numbers and hyphens between words.")}
            </p>
          </div>
          <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 rounded-xl border border-border bg-muted/40 p-3 text-xs">
            <dt className="text-muted-foreground">{tr("Branch")}</dt>
            <dd dir="ltr" className="wrap-anywhere font-mono">
              inf/{suffix}
            </dd>
            <dt className="text-muted-foreground">{tr("Folder")}</dt>
            <dd dir="ltr" className="wrap-anywhere font-mono select-text">
              {path}
            </dd>
          </dl>
          {(problem || error) && (
            <p role="alert" className="wrap-anywhere text-sm text-destructive">
              {problem || `${device} is offline.`}
            </p>
          )}
          {created && (
            <p role="status">
              {tr("Worktree created. Waiting for {device}…", { device })}
            </p>
          )}
          <DialogFooter>
            <DialogClose
              render={
                <Button type="button" variant="outline" disabled={pending} />
              }
            >
              {created ? tr("Close") : tr("Cancel")}
            </DialogClose>
            <Button
              type="submit"
              disabled={!valid || disabled || pending || !!created}
            >
              {pending ? tr("Creating…") : tr("Create worktree")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
