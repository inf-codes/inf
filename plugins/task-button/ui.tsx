import plus from "@iconify-icons/ph/list-plus";
import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@inf.codes/ui/components/dialog";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@inf.codes/ui/components/native-select";
import {
  defineView,
  errorMessage,
  Icon,
  type Selection,
  useArea,
  useCore,
} from "@inf.codes/ui-runtime";
import { useState } from "react";

function TaskButton({ chat }: Selection) {
  const { plugin, state } = useCore();
  const area = useArea("workbench.pages/v1");
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [priority, setPriority] = useState("");
  const [operation, setOperation] = useState<string>();
  const [created, setCreated] = useState<number>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  if (!chat) return null;
  const enabled = state?.plugins.some((item) => item.id === "inf.tasks");
  const chatId = chat.id;
  async function submit() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      let taskId = created;
      if (!taskId) {
        const operationId =
          operation ??
          crypto.randomUUID?.() ??
          crypto.getRandomValues(new Uint32Array(4)).join("-");
        setOperation(operationId);
        const result = await plugin<{ taskId: number }>("inf.tasks", "create", {
          chatId,
          title: title.trim(),
          priority: priority || undefined,
          operationId,
        });
        taskId = result.taskId;
        setCreated(taskId);
      }
      // A missed navigation may be retried without resubmitting the task.
      if (!area.canOpen("inf.tasks-view/detail"))
        throw Error("Enable Automations to open the task.");
      area.open("inf.tasks-view/active");
      area.open("inf.tasks-view/detail", { taskId });
      setOpen(false);
      setTitle("");
      setPriority("");
      setOperation(undefined);
      setCreated(undefined);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) setOpen(next);
      }}
    >
      <DialogTrigger
        data-align="end"
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            className="ml-auto flex-none text-muted-foreground"
          />
        }
        aria-label="Create task"
        title={enabled ? "Create task" : "The tasks plugin is unavailable"}
        disabled={!enabled}
      >
        <Icon glyph={plus} size={18} />
      </DialogTrigger>
      <DialogContent
        showCloseButton={false}
        className="max-h-[80dvh] sm:max-w-[430px]"
      >
        <form
          className="flex min-w-0 flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogTitle>
            {created ? `Created task #${created}` : "Create task"}
          </DialogTitle>
          <p className="truncate text-[12px] text-dim">{chat.title}</p>
          {!created && (
            <>
              {area.canOpen("inf.tasks-view/scheduled") && (
                <Button
                  variant="outline"
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    area.open("inf.tasks-view/scheduled", { source: chatId });
                  }}
                >
                  Schedule agent task
                </Button>
              )}
              <Label className="flex-col items-stretch gap-1.5">
                Task title
                <Input
                  required
                  maxLength={200}
                  disabled={busy}
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    setOperation(undefined);
                  }}
                />
              </Label>
              <Label className="flex-col items-stretch gap-1.5">
                Priority
                <NativeSelect
                  value={priority}
                  disabled={busy}
                  className="w-full"
                  onChange={(e) => {
                    setPriority(e.target.value);
                    setOperation(undefined);
                  }}
                >
                  <NativeSelectOption value="">Use default</NativeSelectOption>
                  <NativeSelectOption value="high">High</NativeSelectOption>
                  <NativeSelectOption value="normal">Normal</NativeSelectOption>
                  <NativeSelectOption value="low">Low</NativeSelectOption>
                </NativeSelect>
              </Label>
            </>
          )}
          {error && (
            <p role="alert" className="wrap-anywhere text-danger">
              {error}
            </p>
          )}
          <div className="mt-1 flex justify-end gap-4">
            <Button
              variant="ghost"
              type="button"
              disabled={busy}
              onClick={() => {
                setOpen(false);
                if (created) {
                  setCreated(undefined);
                  setOperation(undefined);
                  setTitle("");
                  setPriority("");
                  setError("");
                }
              }}
            >
              {created ? "Done" : "Cancel"}
            </Button>
            <Button type="submit" disabled={busy || !title.trim()}>
              {created ? "Open task" : "Create task"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default defineView((ui) =>
  ui.slots.add("workbench.header.actions/v1", (context: Selection) => (
    <TaskButton key={context.chat?.id} {...context} />
  )),
);
