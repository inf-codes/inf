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
} from "@inf.codes/ui/components/dialog";
import { FolderOpen, LoaderCircle } from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import {
  type RefObject,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useComputers } from "../devices/display";
import { pickProjectFolder } from "./folder";
import { createProject, type Project, type ProjectFailure } from "./model";

interface Props {
  nodeId: string;
  dispatch: Dispatch;
  online: boolean;
  local: boolean;
  locked: boolean;
  trigger: RefObject<HTMLButtonElement | null>;
  close: () => void;
  created: (project: Project) => void;
  checkList: () => void;
}

export function AddProject({
  nodeId,
  dispatch,
  online,
  local,
  locked,
  trigger,
  close,
  created,
  checkList,
}: Props) {
  const { t } = useTranslation("projects");
  const computer = useComputers();
  const pathId = useId();
  const nameId = useId();
  const errorId = useId();
  const pathInput = useRef<HTMLInputElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const [path, setPath] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<ProjectFailure | "pickFailed">();
  const [pending, setPending] = useState<"pick" | "create">();
  const running = useRef(false);
  const [result, setResult] = useState<Project>();
  const available = online && !locked;
  const disabled = !available || !!pending || error === "unknown";
  const invalidPath = error === "invalidPath" || error === "invalidFolder";

  useLayoutEffect(() => {
    if (invalidPath) pathInput.current?.focus();
    if (error === "invalidName") nameInput.current?.focus();
  }, [invalidPath, error]);

  // Apply the selection only after React commits the current draft. Changing
  // computers or chats in the same frame unmounts this keyed dialog first.
  useLayoutEffect(() => {
    if (!result) return;
    setResult(undefined);
    if (available) created(result);
    else setError("unknown");
  }, [available, created, result]);

  async function pick() {
    if (!local || running.current || disabled) return;
    running.current = true;
    setPending("pick");
    setError(undefined);
    try {
      const result = await pickProjectFolder();
      if (result) setPath(result);
    } catch {
      setError("pickFailed");
    } finally {
      running.current = false;
      setPending(undefined);
    }
  }

  async function submit() {
    if (running.current || disabled) return;
    running.current = true;
    setPending("create");
    setError(undefined);
    const receipt = await createProject(dispatch, nodeId, path, name);
    running.current = false;
    setPending(undefined);
    if ("error" in receipt) setError(receipt.error);
    else setResult(receipt.project);
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !running.current) close();
      }}
    >
      <DialogContent
        showCloseButton={false}
        initialFocus={pathInput}
        finalFocus={trigger}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain [overflow-wrap:anywhere] motion-reduce:animate-none"
      >
        <DialogHeader>
          <DialogTitle>{t("add")}</DialogTitle>
          <DialogDescription>
            {t("description", { node: computer(nodeId).label })}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid min-w-0 gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            event.stopPropagation();
            void submit();
          }}
        >
          <div className="grid min-w-0 gap-2">
            <Label htmlFor={pathId}>{t("path")}</Label>
            <div className="flex min-w-0 items-center gap-1">
              <Input
                required
                ref={pathInput}
                id={pathId}
                name="path"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                dir="ltr"
                className="h-10 min-w-0 flex-1 sm:h-8"
                disabled={disabled}
                aria-invalid={invalidPath}
                aria-describedby={invalidPath ? errorId : undefined}
                placeholder={t("absolute")}
                value={path}
                onChange={(event) => {
                  setPath(event.target.value);
                  setError(undefined);
                }}
              />
              {local && (
                <Button
                  type="button"
                  size="icon"
                  variant="outline"
                  aria-label={t("browse")}
                  title={t("browse")}
                  className="size-10 sm:size-8"
                  disabled={disabled}
                  onClick={() => void pick()}
                >
                  {pending === "pick" ? (
                    <LoaderCircle
                      aria-hidden="true"
                      className="size-4 motion-safe:animate-spin"
                    />
                  ) : (
                    <FolderOpen aria-hidden="true" className="size-4" />
                  )}
                </Button>
              )}
            </div>
          </div>
          <div className="grid min-w-0 gap-2">
            <Label htmlFor={nameId}>{t("name")}</Label>
            <Input
              ref={nameInput}
              id={nameId}
              name="name"
              autoComplete="off"
              dir="auto"
              className="h-10 sm:h-8"
              disabled={disabled}
              aria-invalid={error === "invalidName"}
              aria-describedby={error === "invalidName" ? errorId : undefined}
              placeholder={t("defaultName")}
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setError(undefined);
              }}
            />
          </div>
          {(!available || error) && (
            <p
              id={errorId}
              role="alert"
              className="text-(length:--text-ui) leading-5"
            >
              {t(error ?? (online ? "locked" : "offline"), {
                node: computer(nodeId).label,
              })}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              className="h-10 sm:h-8"
              disabled={!!pending}
              onClick={close}
            >
              {t("cancel")}
            </Button>
            {error === "unknown" ? (
              <Button
                type="button"
                className="h-10 sm:h-8"
                disabled={!available}
                onClick={checkList}
              >
                {t("check")}
              </Button>
            ) : (
              <Button
                type="submit"
                className="h-10 sm:h-8"
                disabled={!available || pending === "pick"}
                aria-disabled={pending === "create"}
              >
                {pending === "create" && (
                  <LoaderCircle
                    className="size-4 motion-safe:animate-spin"
                    aria-hidden="true"
                  />
                )}
                {t("confirm")}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
