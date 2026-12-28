import chatDesktopEn from "../../apps/web/app/assets/chat-desktop-en.webp";
import chatDesktopRu from "../../apps/web/app/assets/chat-desktop-ru.webp";
import chatPhoneEn from "../../apps/web/app/assets/chat-phone-en.webp";
import chatPhoneRu from "../../apps/web/app/assets/chat-phone-ru.webp";
import devicesDesktopEn from "../../apps/web/app/assets/devices-desktop-en.webp";
import devicesDesktopRu from "../../apps/web/app/assets/devices-desktop-ru.webp";
import devicesPhoneEn from "../../apps/web/app/assets/devices-phone-en.webp";
import devicesPhoneRu from "../../apps/web/app/assets/devices-phone-ru.webp";
import terminalDesktopEn from "../../apps/web/app/assets/terminal-desktop-en.webp";
import terminalDesktopRu from "../../apps/web/app/assets/terminal-desktop-ru.webp";
import terminalPhoneEn from "../../apps/web/app/assets/terminal-phone-en.webp";
import terminalPhoneRu from "../../apps/web/app/assets/terminal-phone-ru.webp";

// Reuse the localized sample sessions, including in the offline mobile document.
const screens = new Map([
  [
    "chats",
    { en: [chatDesktopEn, chatPhoneEn], ru: [chatDesktopRu, chatPhoneRu] },
  ],
  [
    "devices",
    {
      en: [devicesDesktopEn, devicesPhoneEn],
      ru: [devicesDesktopRu, devicesPhoneRu],
    },
  ],
  [
    "terminal",
    {
      en: [terminalDesktopEn, terminalPhoneEn],
      ru: [terminalDesktopRu, terminalPhoneRu],
    },
  ],
]);

export function builtinScreens(id: string, language: string) {
  return screens.get(id)?.[language.startsWith("ru") ? "ru" : "en"];
}
