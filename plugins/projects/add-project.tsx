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
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import { FolderOpen, LoaderCircle } from "lucide-react";
import {
  type RefObject,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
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
  const pathId = useId();
  const nameId = useId();
  const [path, setPath] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<ProjectFailure | "pickFailed">();
  const [pending, setPending] = useState<"pick" | "create">();
  const running = useRef(false);
  const [result, setResult] = useState<Project>();
  const available = online && !locked;
  const disabled = !available || !!pending || error === "unknown";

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
        finalFocus={trigger}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain [overflow-wrap:anywhere]"
      >
        <DialogHeader>
          <DialogTitle>{t("add")}</DialogTitle>
          <DialogDescription>
            {t("description", { node: nodeId })}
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
                id={pathId}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                dir="ltr"
                className="h-10 min-w-0 flex-1 sm:h-8"
                disabled={disabled}
                aria-invalid={
                  error === "invalidPath" || error === "invalidFolder"
                }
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
                      className="size-4 animate-spin"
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
              id={nameId}
              autoComplete="off"
              dir="auto"
              className="h-10 sm:h-8"
              disabled={disabled}
              aria-invalid={error === "invalidName"}
              placeholder={t("defaultName")}
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setError(undefined);
              }}
            />
          </div>
          {(!available || error) && (
            <p role="alert" className="text-[13px] leading-5">
              {t(error ?? (online ? "locked" : "offline"), { node: nodeId })}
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
                disabled={disabled || !path.trim()}
              >
                {pending === "create" && (
                  <LoaderCircle
                    className="size-4 animate-spin"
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
