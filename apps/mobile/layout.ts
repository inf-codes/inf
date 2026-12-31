/** UIKit measurements in window points, mapped 1:1 to the WebView at initial scale. */
export type BarPlacement =
  | { edge: "none" }
  | {
      edge: "left" | "right";
      top: number;
      bottom: number;
      offset: number;
      width: number;
      inset: number;
      division?: number;
      gap?: number;
    };

export type WorkspaceLayout = { bar: BarPlacement; keyboard: number };
