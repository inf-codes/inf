import { useTranslation } from "@inf.codes/i18n";
import type { ReactNode } from "react";
import { useImageDownload } from "./image-download";
import { useOriginalImage } from "./image-generation";
import type { Generation, ReplyImageSource } from "./images";

type Original = Extract<Generation, { status: "completed" }>;

// Codex can put an absolute path in Markdown even when the response is
// viewed on a different device. It is only a hint, never a read capability.
export function originalForLink(path: string, images: Generation[]) {
  if (path.length > 4096) return;
  let local: string;
  try {
    local = decodeURIComponent(path)
      .replaceAll("\\", "/")
      .replace(/^file:\/\//i, "");
  } catch {
    return;
  }
  if (/[\p{Cc}?#%]|(?:^|\/)\.{1,2}(?:\/|$)/u.test(local)) return;
  const match =
    /^(?:(?:\/(?!\/)|~\/|[a-z]:\/)(?:[^/]+\/)*\.codex\/generated_images\/[^/]+\/|sandbox:\/mnt\/data\/)[^/]+\.(png|jpe?g|webp)$/i.exec(
      local,
    );
  if (!match) return;
  const type = `image/${match[1].toLowerCase().replace("jpg", "jpeg")}`;
  const candidates = images.filter(
    (image): image is Original =>
      image.status === "completed" && image.raster.mimeType === type,
  );
  // The provider file name is not part of the journal. Never guess which
  // original to return when several images have the same type.
  return candidates.length === 1 ? candidates[0] : undefined;
}

export function OriginalLink({
  image,
  source,
  children,
}: {
  image: Original;
  source: ReplyImageSource;
  children: ReactNode;
}) {
  const { t } = useTranslation("provider-activity");
  const {
    ref,
    content: src,
    failed,
    retry,
  } = useOriginalImage<HTMLSpanElement>(image, source);
  const { link, error } = useImageDownload(src, image.id);

  return (
    <span ref={ref}>
      {link ? (
        <a
          href={src}
          {...link}
          className="font-medium underline underline-offset-4"
        >
          {children}
        </a>
      ) : failed && source.online ? (
        <button
          type="button"
          className="underline underline-offset-4"
          onClick={retry}
        >
          {children} · {t("retryImage")}
        </button>
      ) : (
        <span
          className="text-muted-foreground"
          aria-busy={source.online}
          title={t(source.online ? "loadingImage" : "imageOffline")}
        >
          {children}
        </span>
      )}
      {error && (
        <span role="alert" className="ml-2 text-destructive">
          {t("saveImageFailed")}
        </span>
      )}
    </span>
  );
}
