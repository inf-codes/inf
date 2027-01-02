import { Toast } from "@base-ui/react/toast";
import { CircleAlert, X } from "./icons";

export const toast = Toast.createToastManager();

type Labels = { close: string; notifications: string };

export function Toaster(labels: Labels) {
  return (
    <Toast.Provider toastManager={toast} limit={3}>
      <Messages {...labels} />
    </Toast.Provider>
  );
}

function Messages({ close, notifications }: Labels) {
  const { toasts } = Toast.useToastManager();
  return (
    <Toast.Portal>
      <Toast.Viewport
        data-slot="toast-viewport"
        aria-label={notifications}
        className="pointer-events-none fixed inset-x-0 top-[calc(3.25rem+env(safe-area-inset-top))] z-[100] mx-auto flex w-[min(22rem,calc(100%-1.5rem))] flex-col gap-2 outline-none"
      >
        {toasts.map((message) => (
          <Toast.Root
            key={message.id}
            toast={message}
            data-slot="toast"
            swipeDirection="up"
            className="pointer-events-auto flex items-center gap-2.5 rounded-2xl border border-border bg-popover py-2 pr-2 pl-3.5 text-popover-foreground shadow-floating outline-none transition-[opacity,translate] duration-150 ease-out data-ending-style:-translate-y-1 data-ending-style:opacity-0 data-limited:hidden data-starting-style:-translate-y-1 data-starting-style:opacity-0 focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
          >
            {message.type === "error" && (
              <CircleAlert className="size-4 shrink-0" aria-hidden="true" />
            )}
            <Toast.Content className="min-w-0 flex-1 text-[13px] leading-5 [overflow-wrap:anywhere]">
              <Toast.Title />
              {message.description && (
                <Toast.Description className="text-muted-foreground" />
              )}
            </Toast.Content>
            <Toast.Close
              className="grid size-8 shrink-0 place-items-center rounded-full text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              aria-label={close}
            >
              <X className="size-3.5" aria-hidden="true" />
            </Toast.Close>
          </Toast.Root>
        ))}
      </Toast.Viewport>
    </Toast.Portal>
  );
}
