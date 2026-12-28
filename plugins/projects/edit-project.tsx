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
import { LoaderCircle } from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import { type RefObject, useEffect, useId, useRef, useState } from "react";
import { useComputers } from "../devices/display";
import {
  changeProject,
  type ProjectFailure,
  type ProjectFolder,
} from "./model";

export interface ProjectEdit {
  action: "rename" | "delete";
  folder: ProjectFolder;
  trigger: HTMLButtonElement;
}

interface Props {
  edit: ProjectEdit;
  nodeId: string;
  dispatch: Dispatch;
  online: boolean;
  current?: ProjectFolder;
  fallback: RefObject<HTMLButtonElement | null>;
  close: () => void;
  checkList: () => void;
}

export function EditProject({
  edit: { action, folder, trigger },
  nodeId,
  dispatch,
  online,
  current,
  fallback,
  close,
  checkList,
}: Props) {
  const { t } = useTranslation("projects");
  const computer = useComputers();
  const nameId = useId();
  const errorId = useId();
  const input = useRef<HTMLInputElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const returnTo = useRef<HTMLButtonElement | null>(trigger);
  const running = useRef(false);
  const [name, setName] = useState(folder.name);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ProjectFailure>();
  const deleting = action === "delete";
  const changed = current?.name !== folder.name || current.path !== folder.path;
  const check = error === "unknown" || error === "changed" || changed;
  const notice = !online
    ? "offline"
    : (error ?? (changed && !pending && "changed"));

  useEffect(() => {
    if (error === "invalidName") input.current?.focus();
  }, [error]);

  async function submit() {
    if (running.current || !online || check) return;
    running.current = true;
    setPending(true);
    setError(undefined);
    const failure = await changeProject(
      dispatch,
      nodeId,
      folder.id,
      deleting ? { action: "delete" } : { action: "rename", name },
    );
    running.current = false;
    setPending(false);
    if (failure) {
      setError(failure);
      return;
    }
    if (deleting) returnTo.current = fallback.current;
    checkList();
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
        initialFocus={deleting ? cancel : input}
        finalFocus={() =>
          returnTo.current?.isConnected ? returnTo.current : fallback.current
        }
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain [overflow-wrap:anywhere] motion-reduce:animate-none"
      >
        <DialogHeader>
          <DialogTitle className="leading-snug">
            {deleting ? t("deleteProject", { name: folder.name }) : t("rename")}
          </DialogTitle>
          <DialogDescription>
            {t(deleting ? "deleteDescription" : "renameDescription", {
              node: computer(nodeId).fullName,
            })}
            <span
              dir="ltr"
              className="mt-2 block max-h-[20dvh] overflow-y-auto font-mono text-xs leading-5 whitespace-pre-wrap select-text"
            >
              {folder.path}
            </span>
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid min-w-0 gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          {!deleting && (
            <div className="grid min-w-0 gap-2">
              <Label htmlFor={nameId}>{t("projectName")}</Label>
              <Input
                ref={input}
                id={nameId}
                name="name"
                required
                autoComplete="off"
                dir="auto"
                className="h-10 sm:h-8"
                value={name}
                readOnly={pending || check}
                aria-invalid={error === "invalidName"}
                aria-describedby={error === "invalidName" ? errorId : undefined}
                onChange={(event) => {
                  setName(event.target.value);
                  setError(undefined);
                }}
              />
            </div>
          )}
          {notice && (
            <p
              id={errorId}
              role="alert"
              className="text-(length:--text-ui) leading-5"
            >
              {t(notice, { node: computer(nodeId).label })}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              ref={cancel}
              variant="outline"
              className="h-10 sm:h-8"
              disabled={pending}
              onClick={close}
            >
              {t("cancel")}
            </Button>
            {check && !pending ? (
              <Button
                type="button"
                className="h-10 sm:h-8"
                disabled={!online}
                onClick={checkList}
              >
                {t("check")}
              </Button>
            ) : (
              <Button
                type="submit"
                variant={deleting ? "destructive" : "default"}
                className="h-10 sm:h-8"
                disabled={!online}
                aria-disabled={pending}
              >
                {pending && (
                  <LoaderCircle
                    aria-hidden="true"
                    className="motion-safe:animate-spin"
                  />
                )}
                {t(deleting ? "delete" : "save")}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
