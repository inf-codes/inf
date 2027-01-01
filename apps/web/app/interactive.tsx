"use client";

import dynamic from "next/dynamic";

// All pages share a route. Load only the interactive section used by each page.
export const Plugins = dynamic(() =>
  import("./plugins").then((m) => m.Plugins),
);
export const Showroom = dynamic(() =>
  import("./showroom").then((m) => m.Showroom),
);
