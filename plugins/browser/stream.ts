import { type Dispatch, isObject } from "@inf.codes/plugin-sdk";
import { useEffect, useRef, useState } from "react";

type Frame = {
  url: string;
  narrow: boolean;
  back: boolean;
  forward: boolean;
  blocked: boolean;
  width: number;
  height: number;
  ready: boolean;
  stream: boolean;
};

export function useStream(
  dispatch: Dispatch,
  node: string,
  id: string | null,
  hidden: boolean,
) {
  const [frame, setFrame] = useState<Frame>();
  const [readFailed, setReadFailed] = useState(false);
  const [retry, refresh] = useState(0);
  const canvas = useRef<HTMLCanvasElement>(null);
  const wake = useRef<(() => void) | null>(null);
  const generation = useRef(0);

  useEffect(() => {
    if (!id || hidden) return;
    let stopped = false,
      legacy = false,
      ready = false;
    let previous: string | null = null,
      after = 0,
      size = "",
      last = "";
    let timer: number,
      animation = 0,
      next = 0;
    const queue: HTMLImageElement[] = [];

    function paint(time: number) {
      animation = 0;
      const image = queue[0];
      const target = canvas.current;
      if (!image || stopped) return;
      if (target && image.complete && time >= next - 1) {
        queue.shift();
        if (image.naturalWidth) {
          if (
            target.width !== image.naturalWidth ||
            target.height !== image.naturalHeight
          ) {
            target.width = image.naturalWidth;
            target.height = image.naturalHeight;
          }
          target.getContext("2d")?.drawImage(image, 0, 0);
          next = Math.max(time, next) + 1000 / 60;
        }
      }
      if (queue.length) animation = requestAnimationFrame(paint);
    }

    async function read() {
      wake.current = null;
      try {
        const data = await dispatch(node, {
          plugin: "browser",
          action: "frame",
          payload: legacy ? { id, previous } : { id, after },
        });
        if (stopped) return;
        if (!isObject(data)) throw Error();
        if (typeof data.digest === "string") legacy = true;
        const blocked = !!data.blocked && typeof data.url !== "string";
        if (!blocked && typeof data.url !== "string") throw Error();
        if (!legacy) {
          if (typeof data.cursor !== "number" || !Array.isArray(data.images))
            throw Error();
          after = data.cursor;
        }
        previous = typeof data.digest === "string" ? data.digest : null;
        const width =
          typeof data.width === "number"
            ? data.width
            : data.narrow
              ? 390
              : 1280;
        const height =
          typeof data.height === "number"
            ? data.height
            : data.narrow
              ? 740
              : 800;
        const key = `${width}x${height}`;
        if (blocked || key !== size) {
          size = key;
          queue.length = 0;
          ready = false;
        }
        if (!blocked) {
          const images = Array.isArray(data.images)
            ? data.images
            : [data.image];
          for (const encoded of images.slice(-12)) {
            if (typeof encoded !== "string") continue;
            const image = new Image();
            image.src = `data:image/jpeg;base64,${encoded}`;
            queue.push(image);
            ready = true;
          }
          if (queue.length > 12) queue.splice(0, queue.length - 6);
          if (!animation && queue.length)
            animation = requestAnimationFrame(paint);
        }
        const current: Frame = {
          url: typeof data.url === "string" ? data.url : "",
          narrow: !!data.narrow,
          back: blocked || !!data.back,
          forward: !!data.forward,
          blocked: !!data.blocked,
          width,
          height,
          ready,
          stream: !legacy,
        };
        const signature = JSON.stringify(current);
        if (signature !== last) {
          last = signature;
          setFrame(current);
          setReadFailed(false);
        }
        if (!legacy) {
          void read();
          return;
        }
        timer = window.setTimeout(read, data.image ? 80 : 350);
        wake.current = () => {
          window.clearTimeout(timer);
          void read();
        };
      } catch (reason) {
        if (stopped) return;
        if (
          !legacy &&
          (reason === "invalid_payload" || reason === "unavailable")
        ) {
          legacy = true;
          void read();
        } else {
          queue.length = 0;
          setReadFailed(true);
        }
      }
    }
    void read();
    return () => {
      stopped = true;
      generation.current++;
      wake.current = null;
      window.clearTimeout(timer);
      cancelAnimationFrame(animation);
    };
  }, [dispatch, node, id, hidden, retry]);
  return { frame, canvas, generation, readFailed, refresh, wake };
}
