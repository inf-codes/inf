"use client";

import {
  ArrowUpRight,
  MessageSquare,
  Smartphone,
  SquareTerminal,
  X,
} from "@inf.codes/ui/components/icons";
import Image from "next/image";
import { useRef, useState } from "react";
import chatDesktopEn from "./assets/chat-desktop-en.webp";
import chatDesktopRu from "./assets/chat-desktop-ru.webp";
import chatPhoneEn from "./assets/chat-phone-en.webp";
import chatPhoneRu from "./assets/chat-phone-ru.webp";
import devicesDesktopEn from "./assets/devices-desktop-en.webp";
import devicesDesktopRu from "./assets/devices-desktop-ru.webp";
import devicesPhoneEn from "./assets/devices-phone-en.webp";
import devicesPhoneRu from "./assets/devices-phone-ru.webp";
import terminalDesktopEn from "./assets/terminal-desktop-en.webp";
import terminalDesktopRu from "./assets/terminal-desktop-ru.webp";
import terminalPhoneEn from "./assets/terminal-phone-en.webp";
import terminalPhoneRu from "./assets/terminal-phone-ru.webp";
import { content, help, type Language } from "./content";

const screens = {
  chat: {
    Icon: MessageSquare,
    guide: "/chats",
    ru: { desktop: chatDesktopRu, mobile: chatPhoneRu },
    en: { desktop: chatDesktopEn, mobile: chatPhoneEn },
  },
  terminal: {
    Icon: SquareTerminal,
    guide: "/terminal",
    ru: { desktop: terminalDesktopRu, mobile: terminalPhoneRu },
    en: { desktop: terminalDesktopEn, mobile: terminalPhoneEn },
  },
  devices: {
    Icon: Smartphone,
    guide: "/mobile",
    ru: { desktop: devicesDesktopRu, mobile: devicesPhoneRu },
    en: { desktop: devicesDesktopEn, mobile: devicesPhoneEn },
  },
};
type Screen = keyof typeof screens;
type Device = "desktop" | "mobile";

export function Showroom({ lang }: { lang: Language }) {
  const [selected, select] = useState<Screen>("chat");
  const [device, setDevice] = useState<Device>("desktop");
  const dialog = useRef<HTMLDialogElement>(null);
  const t = content[lang];
  const current = screens[selected];
  const label = t.screens[selected];
  const images = current[lang];
  const guide = help + (lang === "en" ? "/en" : "") + current.guide;

  function enlarge(target: Device) {
    setDevice(target);
    dialog.current?.setAttribute("closedby", "any");
    dialog.current?.showModal();
  }

  return (
    <>
      <div className="pair" id="screens">
        {(["desktop", "mobile"] as const).map((target) => (
          <button
            className={target}
            type="button"
            key={target}
            onClick={() => enlarge(target)}
            aria-label={`${t.enlarge} · ${t[target]}`}
            aria-haspopup="dialog"
          >
            <Image
              src={images[target]}
              alt={`${label.alt} · ${t[target]}`}
              loading="eager"
              draggable={false}
            />
          </button>
        ))}
      </div>
      <div className="feature-copy">
        <fieldset className="options" aria-label={t.features}>
          {(Object.keys(screens) as Screen[]).map((id) => {
            const { Icon } = screens[id];
            return (
              <button
                type="button"
                key={id}
                aria-pressed={selected === id}
                aria-controls="screens"
                onClick={() => select(id)}
              >
                <Icon aria-hidden="true" />
                {t.screens[id].label}
              </button>
            );
          })}
        </fieldset>
        <p aria-live="polite">{label.description}</p>
        <a className="guide" href={guide}>
          {t.details}
          <ArrowUpRight size={15} aria-hidden="true" />
        </a>
      </div>
      <dialog
        ref={dialog}
        aria-label={t[device]}
        className="viewer"
        data-screen={device}
      >
        <form method="dialog">
          <button type="submit" aria-label={t.close}>
            <X aria-hidden="true" />
          </button>
        </form>
        <div className="viewer-scroll" key={device}>
          <Image alt={label.alt} src={images[device]} />
        </div>
      </dialog>
    </>
  );
}
