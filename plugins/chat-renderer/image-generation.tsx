import { useTranslation } from "@inf.codes/i18n";
import { ImageGeneration } from "@inf.codes/ui/agents/image-generation";
import { CircleStop, ImageOff, WifiOff } from "@inf.codes/ui/components/icons";
import { useSyncExternalStore } from "react";
import { useVisibleDownload } from "./attachments";
import { ImagePreview } from "./image-preview";
import { type Generation, type ReplyImageSource, readImage } from "./images";

type Picture = {
  src?: string;
  width?: number;
  height?: number;
};

export function ImageCard({
  picture,
  prompt,
  status = "complete",
  loading = false,
}: {
  picture?: Picture;
  prompt?: string;
  status?: "queued" | "generating" | "refining" | "complete";
  loading?: boolean;
}) {
  const { t } = useTranslation("provider-activity");
  const { src, width, height } = picture ?? {};
  const dimensions = width && height ? `${width} × ${height}` : "";
  const name = prompt || t("generated");
  const ratio =
    width && height ? Math.min(3, Math.max(0.5, width / height)) : 1;
  return (
    <div
      className="motion-safe:transition-[max-width] motion-safe:duration-300 motion-safe:ease-out"
      style={{
        maxWidth: `min(32rem, ${22 * Math.sqrt(ratio)}rem, ${54 * ratio}dvh)`,
      }}
    >
      <ImageGeneration
        size="fluid"
        status={status}
        statusText={loading ? t("loadingImage") : undefined}
        label={src ? name : undefined}
        prompt={prompt}
        resolution={dimensions}
        aspectRatio={ratio}
        mediaClassName="[&_img]:object-contain"
        statusClassName="text-(length:--text-ui)"
        mediaAction={
          src && <ImagePreview name={name} src={src} dimensions={dimensions} />
        }
      >
        {src && (
          <img
            alt={name}
            decoding="async"
            loading="lazy"
            src={src}
            width={width}
            height={height}
          />
        )}
      </ImageGeneration>
    </div>
  );
}

const noSubscription = () => () => {};

export function useOriginalImage<E extends HTMLElement>(
  image: Generation,
  source?: ReplyImageSource,
) {
  const { id } = image;
  const originals = source?.originals;
  const get = () => originals?.get(id);
  const result = useSyncExternalStore(
    originals?.subscribe ?? noSubscription,
    get,
    get,
  );
  const raster = image.status === "completed" ? image.raster : undefined;
  const { ref } = useVisibleDownload<E, void>(
    source?.dispatch,
    !!raster && !!source?.online && result === undefined,
    async (signal) => {
      // The queue is serial. Check after entering it so a link and a card
      // that become visible together only request and decode one original.
      if (!source || !raster || get() !== undefined) return;
      try {
        const url = await readImage(source, id, raster, signal);
        signal.throwIfAborted();
        const decoded = new Image();
        decoded.src = url;
        await decoded.decode();
        if (
          decoded.naturalWidth !== raster.width ||
          decoded.naturalHeight !== raster.height
        )
          throw Error("Image dimensions changed");
        if (!signal.aborted) source.originals.set(id, url);
      } catch {
        if (!signal.aborted) source.originals.set(id, null);
      }
    },
  );
  return {
    ref,
    content: result ?? undefined,
    failed: result === null,
    retry: () => originals?.set(id, undefined),
  };
}

export function GeneratedImage({
  image,
  source,
}: {
  image: Generation;
  source?: ReplyImageSource;
}) {
  const { t } = useTranslation("provider-activity");
  const { online, status } = source ?? {};
  const { prompt } = image;
  const raster = image.status === "completed" ? image.raster : undefined;
  const {
    ref,
    content: src,
    failed,
    retry,
  } = useOriginalImage<HTMLDivElement>(image, source);

  const pending =
    image.status === "queued" ||
    image.status === "generating" ||
    image.status === "refining"
      ? image.status
      : undefined;
  const stopped =
    image.status === "cancelled" || (pending && status === "cancelled");
  const offline =
    !src && online === false && (pending || image.status === "completed");
  const error = image.status === "failed" || (pending && status === "failed");
  const missing =
    image.status === "unavailable" ||
    (pending && (status === "interrupted" || status === "completed"));
  if (stopped || offline || error || missing || failed) {
    const Icon = stopped ? CircleStop : offline ? WifiOff : ImageOff;
    return (
      <div
        ref={ref}
        className="flex flex-wrap items-center gap-x-3 gap-y-1 text-(length:--text-ui) text-muted-foreground"
      >
        <span role="status" className="inline-flex items-center gap-2">
          <Icon aria-hidden="true" className="size-4 shrink-0" />
          {t(
            stopped
              ? "imageCancelled"
              : offline
                ? "imageOffline"
                : error
                  ? "imageFailed"
                  : failed
                    ? "imageReadFailed"
                    : "imageUnavailable",
          )}
        </span>
        {failed && online && (
          <button
            type="button"
            className="min-h-10 rounded-sm font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring sm:min-h-8"
            onClick={retry}
          >
            {t("retryImage")}
          </button>
        )}
      </div>
    );
  }
  return (
    <div ref={ref}>
      <ImageCard
        status={src ? "complete" : (pending ?? "refining")}
        loading={image.status === "completed" && !src}
        prompt={prompt}
        picture={{ src, width: raster?.width, height: raster?.height }}
      />
    </div>
  );
}
