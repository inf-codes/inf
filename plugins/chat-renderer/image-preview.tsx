import { useTranslation } from "@inf.codes/i18n";
import { Button, buttonVariants } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@inf.codes/ui/components/dialog";
import {
  Check,
  Copy,
  Download,
  Expand,
  X,
  ZoomIn,
  ZoomOut,
} from "@inf.codes/ui/components/icons";
import {
  type MouseEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useImageDownload } from "./image-download";

type Preview = {
  src: string;
  name: string;
  dimensions: string;
};

const barMargins =
  "in-data-[vertical-bar=left]:ml-(--bar-inset) in-data-[vertical-bar=right]:mr-(--bar-inset)";
const controlSize = "size-10 max-md:size-12 in-data-mobile-app:size-12";

// Clipboard implementations commonly accept PNG only. Supply the promise
// during the gesture so WebKit keeps user activation while encoding.
async function asPng(image: HTMLImageElement) {
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d");
  if (!context) throw Error("No canvas");
  context.drawImage(image, 0, 0);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(Error("PNG encoding failed"))),
      "image/png",
    );
  });
}

function Viewer({ src, name, dimensions }: Preview) {
  const { t } = useTranslation("provider-activity");
  const { link, error } = useImageDownload(src);
  const viewport = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const [zoom, setZoom] = useState<{ width: number; x: number; y: number }>();
  const [copy, setCopy] = useState<"idle" | "copying" | "copied" | "failed">(
    "idle",
  );
  const canCopy =
    typeof ClipboardItem !== "undefined" &&
    typeof navigator.clipboard?.write === "function";
  const scaleLabel = t(zoom ? "fitImage" : "zoomImage");
  const Zoom = zoom ? ZoomOut : ZoomIn;

  function toggleZoom(event?: MouseEvent) {
    if (zoom || !image.current) return setZoom(undefined);
    const rect = image.current.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    setZoom({
      width: Math.max(
        rect.width * 2,
        Math.min(image.current.naturalWidth, rect.width * 3),
      ),
      x: event?.detail ? (event.clientX - rect.x) / rect.width : 0.5,
      y: event?.detail ? (event.clientY - rect.y) / rect.height : 0.5,
    });
  }

  useLayoutEffect(() => {
    const box = viewport.current;
    if (!box || !zoom) return;
    box.scrollLeft = box.scrollWidth * zoom.x - box.clientWidth / 2;
    box.scrollTop = box.scrollHeight * zoom.y - box.clientHeight / 2;
  }, [zoom]);

  useEffect(() => {
    if (copy !== "failed" && copy !== "copied") return;
    const timer = setTimeout(() => setCopy("idle"), 2500);
    return () => clearTimeout(timer);
  }, [copy]);

  async function copyImage() {
    if (!image.current || copy === "copying") return;
    setCopy("copying");
    try {
      await navigator.clipboard.write([
        new ClipboardItem({ "image/png": asPng(image.current) }),
      ]);
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
  }

  return (
    <>
      <div className={`min-w-0 self-center px-4 py-2 sm:px-5 ${barMargins}`}>
        <DialogTitle dir="auto" className="truncate text-sm font-medium">
          {name}
        </DialogTitle>
        <DialogDescription className="font-mono text-xs tabular-nums">
          {dimensions || t("generated")}
        </DialogDescription>
      </div>
      <div
        className={`flex items-center justify-center gap-1 px-2 py-1.5 sm:px-4 max-md:row-start-3 max-md:gap-2 in-data-mobile-app:row-start-3 in-data-mobile-app:gap-2 sm:in-data-mobile-app:gap-4 in-data-[vertical-bar]:pb-3.5 ${barMargins}`}
      >
        {link && (
          <a
            {...link}
            href={src}
            className={buttonVariants({
              variant: "ghost",
              size: "icon",
              className: controlSize,
            })}
            title={t("saveImage")}
            aria-label={t("saveImage")}
          >
            <Download />
          </a>
        )}
        {canCopy && (
          <Button
            type="button"
            className={controlSize}
            variant="ghost"
            size="icon"
            title={t("copyImage")}
            aria-label={t("copyImage")}
            onClick={copyImage}
          >
            {copy === "copied" ? <Check /> : <Copy />}
          </Button>
        )}
        <Button
          type="button"
          className={controlSize}
          variant="ghost"
          size="icon"
          aria-label={scaleLabel}
          title={scaleLabel}
          onClick={() => toggleZoom()}
        >
          <Zoom />
        </Button>
        <DialogClose
          aria-label={t("closeImage")}
          title={t("closeImage")}
          render={
            <Button className={controlSize} variant="ghost" size="icon" />
          }
        >
          <X />
        </DialogClose>
      </div>
      <div
        ref={viewport}
        className="col-span-full row-start-2 min-h-0 min-w-0 overflow-auto overscroll-contain [container-type:size]"
      >
        <button
          type="button"
          className="grid min-h-full min-w-full place-items-center outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          aria-label={name}
          tabIndex={-1}
          onClick={toggleZoom}
        >
          <img
            ref={image}
            src={src}
            alt={name}
            style={{ width: zoom?.width }}
            className={
              zoom
                ? "h-auto max-w-none cursor-zoom-out"
                : "max-h-[100cqh] max-w-[100cqw] cursor-zoom-in object-contain"
            }
          />
        </button>
      </div>
      <div
        role="status"
        className="pointer-events-none absolute col-span-full row-start-2 row-end-3 bottom-6 left-1/2 -translate-x-1/2 rounded-full bg-foreground px-3 py-1.5 text-xs text-background shadow-sm empty:hidden"
      >
        {copy === "copied"
          ? t("imageCopied")
          : copy === "failed"
            ? t("copyImageFailed")
            : error
              ? t("saveImageFailed")
              : null}
      </div>
    </>
  );
}

export function ImagePreview(props: Preview) {
  const { t } = useTranslation("provider-activity");
  return (
    <Dialog>
      <DialogTrigger
        type="button"
        aria-label={t("openImage", { name: props.name })}
        className="group absolute inset-0 cursor-zoom-in rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="absolute right-2 bottom-2 grid size-8 place-items-center rounded-full bg-background/85 text-foreground motion-safe:transition-opacity [@media(hover:hover)]:opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100">
          <Expand aria-hidden="true" className="size-4" />
        </span>
      </DialogTrigger>
      <DialogContent
        showCloseButton={false}
        className="h-dvh max-h-none max-w-none grid-cols-[minmax(0,1fr)_auto] grid-rows-[auto_minmax(0,1fr)] gap-0 rounded-none bg-background p-0 pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)] text-foreground ring-0 motion-reduce:animate-none sm:max-w-none max-md:grid-cols-1 in-data-mobile-app:grid-cols-1"
      >
        <Viewer {...props} />
      </DialogContent>
    </Dialog>
  );
}
