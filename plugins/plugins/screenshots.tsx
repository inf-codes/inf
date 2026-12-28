import { useTranslation } from "@inf.codes/i18n";
import type { CommunityPlugin } from "@inf.codes/plugin-sdk/community";
import { ImageOff, LoaderCircle, ZoomIn } from "@inf.codes/ui/components/icons";
import { invoke } from "@tauri-apps/api/core";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { GalleryViewer } from "../chat-renderer/image-preview";
import { builtinScreens } from "./previews";

type Shot = { alt: string; src: string | null | undefined };

export const ScreenshotTarget = createContext<HTMLDivElement | null>(null);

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
  const target = useContext(ScreenshotTarget);
  const [index, setIndex] = useState(0);
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState<Set<number>>(new Set());
  const trigger = useRef<HTMLButtonElement>(null);
  const current = shots[index];
  const available = shots.flatMap((shot, i) =>
    shot.src && !failed.has(i) ? [i] : [],
  );
  function move(direction: -1 | 1) {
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
              aria-expanded={open && i === index}
              onClick={(event) => {
                trigger.current = event.currentTarget;
                setIndex(i);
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
      {open &&
        current.src &&
        target &&
        createPortal(
          <GalleryViewer
            src={current.src}
            name={current.alt}
            dimensions={`${index + 1} / ${shots.length}`}
            onOutsideClick={() => setOpen(false)}
            close={() => {
              setOpen(false);
              trigger.current?.focus({ preventScroll: true });
            }}
            navigation={
              available.length > 1
                ? {
                    previous: t("screens.previous"),
                    next: t("screens.next"),
                    move,
                  }
                : undefined
            }
          />,
          target,
        )}
    </section>
  );
}
