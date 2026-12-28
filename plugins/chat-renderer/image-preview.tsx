import { useTranslation } from "@inf.codes/i18n";
import { Button, buttonVariants } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@inf.codes/ui/components/dialog";
import { FilePreview } from "@inf.codes/ui/components/file-preview";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  Download,
  Expand,
  Hand,
  LoaderCircle,
  MessageSquare,
  X,
  ZoomIn,
  ZoomOut,
} from "@inf.codes/ui/components/icons";
import {
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { LocalFile } from "../chats/attachments";
import { renderImage } from "./annotation-export";
import { AnnotationPanel, annotationAction } from "./annotation-panel";
import type { Point } from "./annotations";
import { useImageDownload } from "./image-download";
import { ImageStage, type Zoom } from "./image-stage";
import { type Annotations, useAnnotations } from "./use-annotations";

type Preview = {
  src: string;
  name: string;
  dimensions?: string;
  source?: LocalFile;
  children?: ReactNode;
  className?: string;
};

const controlSize = "size-9 max-md:size-10 pointer-coarse:size-10";
const shortcut =
  "rounded bg-current/10 px-1.5 py-0.5 font-sans text-xs max-md:hidden pointer-coarse:hidden";

type Picture = Pick<Preview, "src" | "name" | "dimensions"> & {
  close: () => void;
};

type Navigation = {
  previous: string;
  next: string;
  move: (step: -1 | 1) => void;
};

type GalleryControls = {
  onOutsideClick: () => void;
  navigation?: Navigation;
};

type Markup = {
  state: Annotations;
  active: boolean;
  start: () => void;
};

// Catalog previews have no draft or annotation session, even if a chat
// is still mounted behind the catalog.
export function GalleryViewer({
  onOutsideClick,
  navigation,
  ...picture
}: Picture & GalleryControls) {
  const download = useImageDownload(picture.src);
  return (
    <Viewer
      {...picture}
      download={download}
      gallery={{ onOutsideClick, navigation }}
    />
  );
}

// A screenshot sits above the plugin page. Only the image and toolbar
// receive pointer events, including when their widths differ.
function FloatingImage({
  name,
  dimensions,
  onOutsideClick,
  onKeyDown,
  children,
}: Pick<Picture, "name" | "dimensions"> & {
  onOutsideClick: () => void;
  onKeyDown: (event: KeyboardEvent) => void;
  children: ReactNode;
}) {
  const figure = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    figure.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const outside = (event: MouseEvent) => {
      if (
        event.target instanceof Node &&
        !figure.current?.contains(event.target)
      )
        onOutsideClick();
    };
    document.addEventListener("click", outside, true);
    return () => document.removeEventListener("click", outside, true);
  }, [onOutsideClick]);

  return (
    <figure
      ref={figure}
      tabIndex={-1}
      aria-label={name}
      onKeyDown={onKeyDown}
      className="pointer-events-none absolute top-0 left-1/2 m-0 w-max -translate-x-1/2 -translate-y-1/2 outline-none [--image-width:min(calc(100cqw-1.5rem),72rem)] [--image-height:min(65cqh,calc(84cqh-5rem))] [--viewer-height:calc(var(--image-height)+4rem)]"
    >
      <figcaption className="sr-only" aria-live="polite" dir="auto">
        {name} {dimensions}
      </figcaption>
      {children}
    </figure>
  );
}

function ChatViewer({
  src,
  name,
  dimensions,
  source,
  close,
  annotating,
  start,
}: Preview & {
  close: () => void;
  annotating: boolean;
  start: () => void;
}) {
  const download = useImageDownload(src);
  const state = useAnnotations(
    source?.name ??
      (dimensions === undefined || !download.link
        ? name
        : download.link.download),
    close,
    source,
  );
  return (
    <Viewer
      src={src}
      name={name}
      dimensions={dimensions}
      close={close}
      download={download}
      markup={{ state, active: annotating, start }}
    />
  );
}

function Viewer({
  src,
  name,
  dimensions,
  close,
  gallery,
  markup,
  download: { link, error },
}: Picture & { download: ReturnType<typeof useImageDownload> } & (
    | { gallery: GalleryControls; markup?: never }
    | { gallery?: never; markup: Markup }
  )) {
  const { t } = useTranslation("provider-activity");
  const navigation = gallery?.navigation;
  const state = markup?.state;
  const annotating = markup?.active;
  const image = useRef<HTMLImageElement>(null);
  const [zoom, setZoom] = useState<Zoom>();
  const [pan, setPan] = useState(false);
  const [loaded, setLoaded] = useState<"loading" | "ready" | "failed">(
    "loading",
  );
  const [copy, setCopy] = useState<"idle" | "copying" | "copied" | "failed">(
    "idle",
  );
  const canCopy =
    typeof ClipboardItem !== "undefined" &&
    typeof navigator.clipboard?.write === "function";
  const scaleLabel = t(zoom ? "fitImage" : "zoomImage");
  const ZoomIcon = zoom ? ZoomOut : ZoomIn;
  const ready = loaded === "ready";
  const finish = () => void state?.finish(image.current);

  function move(step: -1 | 1) {
    if (!navigation) return;
    setZoom(undefined);
    setCopy("idle");
    navigation.move(step);
  }

  function toggleZoom(point: Point = { x: 0.5, y: 0.5 }) {
    setPan(false);
    if (zoom || !image.current) return setZoom(undefined);
    const rect = image.current.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const width = Math.max(
      rect.width * 2,
      Math.min(image.current.naturalWidth, rect.width * 3),
    );
    setZoom({
      width,
      percent: Math.round((width * 100) / image.current.naturalWidth),
      ...point,
    });
  }

  useEffect(() => {
    if (copy !== "failed" && copy !== "copied") return;
    const timer = setTimeout(() => setCopy("idle"), 2500);
    return () => clearTimeout(timer);
  }, [copy]);

  async function copyImage() {
    if (!image.current || copy === "copying") return;
    setCopy("copying");
    try {
      // Supply the promise during the gesture to retain WebKit activation.
      await navigator.clipboard.write([
        new ClipboardItem({
          "image/png": renderImage(image.current, []).then(({ blob }) => blob),
        }),
      ]);
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
  }

  function key(event: KeyboardEvent) {
    if (
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229
    )
      return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      if (state?.editor) state.cancel();
      else if (annotating) finish();
      else close();
      return;
    }
    if (state?.editor || event.repeat) return;
    if (event.ctrlKey || event.metaKey) {
      if (annotating && event.code === "KeyZ" && !event.shiftKey) {
        event.preventDefault();
        state?.revert();
      }
    } else if (!event.altKey) {
      if (
        navigation &&
        (event.key === "ArrowLeft" || event.key === "ArrowRight")
      ) {
        event.preventDefault();
        move(event.key === "ArrowRight" ? 1 : -1);
        return;
      }
      if (!ready) return;
      if (
        markup &&
        (event.code === "KeyC" || event.key.toLowerCase() === "c") &&
        !annotating &&
        !markup.state.limit
      ) {
        event.preventDefault();
        markup.start();
      }
      if (["+", "=", "-", "0"].includes(event.key)) {
        event.preventDefault();
        if (Boolean(zoom) === (event.key === "-" || event.key === "0"))
          toggleZoom();
      }
    }
  }

  const notice =
    loaded === "failed"
      ? t("imageReadFailed")
      : !annotating && state?.limit
        ? t(state.limit)
        : copy === "copied"
          ? t("imageCopied")
          : copy === "failed"
            ? t("copyImageFailed")
            : error
              ? t("saveImageFailed")
              : null;

  const picture = (
    <div className="relative flex max-h-[var(--viewer-height,100cqh)] min-h-0 min-w-0 max-w-(--image-width) flex-col items-center gap-3">
      <ImageStage
        image={image}
        src={src}
        name={name}
        state={annotating ? state : undefined}
        zoom={zoom}
        toggleZoom={toggleZoom}
        pan={pan}
        floating={!!gallery}
        onSwipe={navigation ? move : undefined}
        onLoad={() => setLoaded("ready")}
        onError={() => setLoaded("failed")}
      />
      {loaded === "loading" && !gallery && (
        <LoaderCircle
          aria-label={t("loadingImage")}
          className="size-6 motion-safe:animate-spin"
        />
      )}
      <div
        className={`pointer-events-auto flex shrink-0 items-center gap-0.5 rounded-2xl bg-popover/95 p-1 text-popover-foreground shadow-floating ring-1 ring-foreground/10 ${state?.editor ? "max-md:[@media(max-height:580px)]:hidden" : ""}`}
      >
        {navigation &&
          ([-1, 1] as const).map((step) => {
            const label = step === -1 ? navigation.previous : navigation.next;
            return (
              <Button
                key={step}
                type="button"
                variant="ghost"
                size="icon"
                className={controlSize}
                aria-label={label}
                title={label}
                aria-keyshortcuts={step === -1 ? "ArrowLeft" : "ArrowRight"}
                onClick={() => move(step)}
              >
                {step === -1 ? <ArrowLeft /> : <ArrowRight />}
              </Button>
            );
          })}
        <Button
          type="button"
          className={`${controlSize} md:pointer-fine:w-auto md:pointer-fine:gap-1.5 md:pointer-fine:px-2`}
          variant="ghost"
          size="icon"
          disabled={!ready}
          aria-label={scaleLabel}
          title={scaleLabel}
          onClick={() => toggleZoom()}
        >
          <ZoomIcon />
          <span className="text-xs tabular-nums max-md:hidden pointer-coarse:hidden">
            {zoom ? `${zoom.percent}%` : t("annotations.fitted")}
          </span>
        </Button>
        {annotating && zoom && (
          <Button
            type="button"
            className={controlSize}
            variant={pan ? "secondary" : "ghost"}
            size="icon"
            aria-label={t("annotations.pan")}
            title={t("annotations.pan")}
            aria-pressed={pan}
            onClick={() => setPan(!pan)}
          >
            <Hand />
          </Button>
        )}
        {markup && state && (
          <Button
            type="button"
            variant={annotating ? "default" : "ghost"}
            className={`h-9 max-md:h-10 pointer-coarse:h-10 max-sm:px-2 ${annotating ? annotationAction : ""}`}
            disabled={
              !ready ||
              state.saving ||
              !!state.editor ||
              (!!state.limit && (!annotating || !!state.notes.length))
            }
            onClick={annotating ? finish : markup.start}
            aria-label={t(
              annotating ? "annotations.done" : "annotations.start",
            )}
            aria-keyshortcuts={annotating ? "Escape" : "C"}
          >
            {state.saving ? (
              <LoaderCircle className="animate-spin" />
            ) : (
              <MessageSquare />
            )}
            {t(annotating ? "annotations.done" : "annotations.start")}
            <kbd className={shortcut}>{annotating ? "Esc" : "C"}</kbd>
          </Button>
        )}
        <span className="mx-0.5 h-5 w-px bg-foreground/10" />
        {canCopy && (
          <Button
            type="button"
            className={controlSize}
            variant="ghost"
            size="icon"
            title={t("copyImage")}
            aria-label={t("copyImage")}
            disabled={!ready || copy === "copying"}
            focusableWhenDisabled={copy === "copying"}
            aria-busy={copy === "copying"}
            onClick={copyImage}
          >
            {copy === "copied" ? <Check /> : <Copy />}
          </Button>
        )}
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
        {!annotating && (
          <Button
            type="button"
            className={controlSize}
            variant="ghost"
            size="icon"
            aria-label={t("closeImage")}
            title={t("closeImage")}
            onClick={close}
          >
            <X />
          </Button>
        )}
      </div>
      <div
        role="status"
        className="pointer-events-none absolute bottom-16 left-1/2 w-max max-w-full -translate-x-1/2 rounded-xl bg-foreground px-3 py-1.5 text-center text-xs text-background shadow-sm empty:hidden"
      >
        {notice}
      </div>
    </div>
  );

  if (gallery) {
    return (
      <FloatingImage
        name={name}
        dimensions={dimensions}
        onOutsideClick={gallery.onOutsideClick}
        onKeyDown={key}
      >
        {picture}
      </FloatingImage>
    );
  }

  return (
    <DialogContent
      showCloseButton={false}
      onKeyDown={key}
      onClick={(event) => {
        if (
          !annotating &&
          event.target instanceof Element &&
          !event.target.closest("button, a")
        )
          close();
      }}
      className="h-dvh max-h-none max-w-none grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] gap-0 overflow-hidden rounded-none bg-black/30 p-1 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] text-foreground ring-0 motion-reduce:animate-none sm:max-w-none sm:px-4"
    >
      <div className="flex min-h-0 min-w-0 items-center justify-center [container-type:size] [--mark:#2851ca] in-data-[vertical-bar=left]:ml-(--bar-inset) in-data-[vertical-bar=right]:mr-(--bar-inset)">
        <DialogTitle dir="auto" className="sr-only">
          {name}
        </DialogTitle>
        <DialogDescription className="sr-only">
          {dimensions || name}
        </DialogDescription>
        <div
          className={`flex max-h-full w-full items-center justify-center gap-3 max-md:flex-col [--image-width:100cqw] [--image-height:calc(100cqh-4rem)] ${annotating ? "[--notes-width:clamp(17rem,30cqw,22rem)] md:[--image-width:calc(100cqw-var(--notes-width)-0.75rem)] max-md:[--image-height:calc(57cqh-4.75rem)] md:items-start" : ""} ${state?.editor ? "max-md:[@media(max-height:580px)]:[--image-height:calc(100cqh-12rem)]" : ""}`}
        >
          {picture}
          {annotating && state && (
            <AnnotationPanel state={state} finish={finish} />
          )}
        </div>
      </div>
    </DialogContent>
  );
}

export function ImagePreview(props: Preview) {
  const { t } = useTranslation("provider-activity");
  const [open, setOpen] = useState(false);
  const [annotating, setAnnotating] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) setAnnotating(false);
        if (next || !annotating) setOpen(next);
      }}
    >
      <DialogTrigger
        type="button"
        aria-label={
          props.children ? props.name : t("openImage", { name: props.name })
        }
        title={props.name}
        className={
          props.className ??
          "group absolute inset-0 cursor-zoom-in rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        }
      >
        {props.children ?? (
          <span className="absolute right-2 bottom-2 grid size-8 place-items-center rounded-full bg-background/85 text-foreground motion-safe:transition-opacity [@media(hover:hover)]:opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100">
            <Expand aria-hidden="true" className="size-4" />
          </span>
        )}
      </DialogTrigger>
      {open && (
        <ChatViewer
          {...props}
          annotating={annotating}
          start={() => setAnnotating(true)}
          close={() => setOpen(false)}
        />
      )}
    </Dialog>
  );
}

export function AttachmentPreview({
  source,
  ...props
}: ComponentProps<typeof FilePreview> & { source?: LocalFile }) {
  return props.image ? (
    <ImagePreview
      src={props.image}
      source={source}
      name={props.name}
      className={props.className}
    >
      {props.children}
    </ImagePreview>
  ) : (
    <FilePreview {...props} />
  );
}
