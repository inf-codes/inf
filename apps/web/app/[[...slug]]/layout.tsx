import "@fontsource-variable/geist";
import "@inf.codes/ui/mascot.css";
import "../style.css";
import type { Viewport } from "next";
import { language } from "../language";

export const viewport: Viewport = {
  colorScheme: "dark",
  themeColor: "#020a22",
};

export default async function Layout({
  children,
  params,
}: LayoutProps<"/[[...slug]]">) {
  return (
    <html lang={await language(params)}>
      <body>{children}</body>
    </html>
  );
}
