import { useTranslation } from "@inf.codes/i18n";
import type { CommunityPlugin } from "@inf.codes/plugin-sdk/community";
import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import {
  ArrowLeft,
  ArrowRight,
  ImageOff,
  LoaderCircle,
  X,
  ZoomIn,
  ZoomOut,
} from "@inf.codes/ui/components/icons";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { builtinScreens } from "./previews";

type Shot = { alt: string; src: string | null | undefined };

async function loadImage(
  { id, sha256 }: CommunityPlugin,
  index: number,
  path: string,
) {
  const bytes = await invoke<ArrayBuffer>("community_screenshot", {
    id,
    sha256,
    index,
  });
  const type = path.endsWith(".webp")
    ? "image/webp"
    : path.endsWith(".png")
      ? "image/png"
      : "image/jpeg";
  // Keep the existing desktop img-src policy. The native process has already
  // validated the image and the page never connects to an external origin.
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsDataURL(new Blob([bytes], { type }));
  });
}

// A pinned image can be reused across tabs. Keep at most one full gallery
// in memory and let the next visit retry a failed request.
const previews = new Map<string, Promise<string>>();
function preview(offer: CommunityPlugin, index: number, path: string) {
  const key = `${offer.source}#${path}`;
  const hit = previews.get(key);
  if (hit) return hit;
  const oldest = previews.keys().next().value;
  if (previews.size >= 6 && oldest) previews.delete(oldest);
  const request = loadImage(offer, index, path);
  previews.set(key, request);
  void request.catch(() => {
    if (previews.get(key) === request) previews.delete(key);
  });
  return request;
}

export function CommunityScreens({ offer }: { offer: CommunityPlugin }) {
  const [images, setImages] = useState<Record<string, string | null>>({});
  useEffect(() => {
    let active = true;
    offer.screenshots?.forEach(({ path }, index) => {
      void preview(offer, index, path)
        .catch(() => null)
        .then((src) => {
          if (active) setImages((current) => ({ ...current, [path]: src }));
        });
    });
    return () => {
      active = false;
    };
  }, [offer]);
  if (!offer.screenshots?.length) return null;
  return (
    <Gallery
      shots={offer.screenshots.map(({ alt, path }) => ({
        alt,
        src: images[path],
      }))}
    />
  );
}

export function BuiltinScreens({ id }: { id: string }) {
  const { t, i18n } = useTranslation("plugins");
  const sources = builtinScreens(id, i18n.language);
  if (!sources) return null;
  return (
    <Gallery
      shots={sources.map((src, i) => ({
        src,
        alt: t(i ? "screens.phone" : "screens.desktop", {
          description: t(`screens.${id}`),
        }),
      }))}
    />
  );
}

function Gallery({ shots }: { shots: Shot[] }) {
  const { t } = useTranslation("plugins");
  const [index, setIndex] = useState(0);
  const [open, setOpen] = useState(false);
  const [zoom, setZoom] = useState(false);
  const [failed, setFailed] = useState<Set<number>>(new Set());
  const trigger = useRef<HTMLButtonElement>(null);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const current = shots[index];
  const available = shots.flatMap((shot, i) =>
    shot.src && !failed.has(i) ? [i] : [],
  );
  function move(direction: number) {
    if (available.length < 2) return;
    setZoom(false);
    setIndex(
      available[
        (available.indexOf(index) + direction + available.length) %
          available.length
      ],
    );
  }
  return (
    <section className="mb-6 min-w-0" aria-label={t("screens.title")}>
      <h2 className="ui-heading mb-3">{t("screens.title")}</h2>
      <div className="flex snap-x snap-proximity gap-3 overflow-x-auto overscroll-x-contain pb-1">
        {shots.map(({ src, alt }, i) =>
          src && !failed.has(i) ? (
            <button
              type="button"
              key={alt + i}
              aria-label={t("screens.enlarge", { alt })}
              aria-haspopup="dialog"
              onClick={(event) => {
                trigger.current = event.currentTarget;
                setIndex(i);
                setZoom(false);
                setOpen(true);
              }}
              className="group relative grid h-44 max-w-[86%] shrink-0 cursor-zoom-in snap-start place-items-center overflow-hidden rounded-xl border bg-muted/40 outline-none transition-colors hover:border-foreground/30 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:h-60"
            >
              <img
                className="h-full max-h-44 max-w-full object-contain sm:max-h-60"
                src={src}
                alt={alt}
                draggable={false}
                onError={() => setFailed((current) => new Set(current).add(i))}
              />
              <span className="absolute right-2 bottom-2 rounded-full bg-background/90 p-2 text-foreground opacity-0 shadow-sm transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                <ZoomIn className="size-4" aria-hidden="true" />
              </span>
            </button>
          ) : (
            <div
              key={alt + i}
              className="grid h-44 w-52 max-w-[80%] shrink-0 place-content-center justify-items-center gap-2 rounded-xl border bg-muted/40 px-4 text-center text-xs text-muted-foreground sm:h-60"
            >
              {src === undefined ? (
                <LoaderCircle
                  aria-label={t("screens.loading")}
                  className="size-5 animate-spin"
                />
              ) : (
                <>
                  <ImageOff aria-hidden="true" className="size-5" />
                  <span>{t("screens.failed", { alt })}</span>
                </>
              )}
            </div>
          ),
        )}
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          showCloseButton={false}
          finalFocus={trigger}
          className="flex h-[94dvh] w-[96vw] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-[96vw]"
          onKeyDown={(event) => {
            if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
              event.preventDefault();
              move(event.key === "ArrowRight" ? 1 : -1);
            }
          }}
        >
          <div className="flex items-center justify-between gap-2 border-b px-2 py-1.5">
            <DialogTitle className="min-w-0 truncate px-2 text-sm">
              {t("screens.title")} · {index + 1} / {shots.length}
            </DialogTitle>
            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="icon"
                className="pointer-coarse:size-11"
                aria-label={t(zoom ? "screens.fit" : "screens.zoom")}
                onClick={() => setZoom(!zoom)}
              >
                {zoom ? <ZoomOut /> : <ZoomIn />}
              </Button>
              <DialogClose
                render={
                  <Button
                    variant="ghost"
                    size="icon"
                    className="pointer-coarse:size-11"
                    aria-label={t("close")}
                  />
                }
              >
                <X />
              </DialogClose>
            </div>
          </div>
          <div
            key={index}
            className="flex min-h-0 flex-1 overflow-auto overscroll-contain bg-muted/30"
            onTouchStart={(event) => {
              const point = event.touches[0];
              touch.current =
                zoom || event.touches.length !== 1
                  ? null
                  : { x: point.clientX, y: point.clientY };
            }}
            onTouchEnd={(event) => {
              const start = touch.current;
              touch.current = null;
              if (!start) return;
              const point = event.changedTouches[0];
              const dx = point.clientX - start.x;
              if (
                Math.abs(dx) >
                Math.max(50, Math.abs(point.clientY - start.y) * 1.5)
              )
                move(dx < 0 ? 1 : -1);
            }}
          >
            <img
              src={current.src ?? undefined}
              alt={current.alt}
              draggable={false}
              className={
                zoom
                  ? "m-auto max-w-none shrink-0"
                  : "m-auto size-full object-contain"
              }
            />
          </div>
          <div className="flex items-center justify-between gap-2 border-t p-2">
            {available.length > 1 && (
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("screens.previous")}
                className="pointer-coarse:size-11"
                onClick={() => move(-1)}
              >
                <ArrowLeft />
              </Button>
            )}
            <p
              className="max-h-24 flex-1 overflow-auto text-center text-sm [overflow-wrap:anywhere]"
              aria-live="polite"
            >
              {current.alt}
            </p>
            {available.length > 1 && (
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("screens.next")}
                className="pointer-coarse:size-11"
                onClick={() => move(1)}
              >
                <ArrowRight />
              </Button>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
