import "@fontsource-variable/geist";
import "@inf.codes/ui/mascot.css";
import "../style.css";
import type { Viewport } from "next";
import { pageInfo } from "../language";

export const viewport: Viewport = {
  colorScheme: "dark",
  themeColor: "#020a22",
};

export default async function Layout({
  children,
  params,
}: LayoutProps<"/[[...slug]]">) {
  return (
    <html lang={(await pageInfo(params)).lang}>
      <body>{children}</body>
    </html>
  );
}
