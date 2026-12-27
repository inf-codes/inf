import "@fontsource-variable/geist";
import "@inf.codes/ui/mascot.css";
import "../style.css";
import { language } from "../language";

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
