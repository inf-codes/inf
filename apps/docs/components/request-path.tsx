"use client";

import { useState } from "react";
import "./request-path.css";

const steps = [
  {
    label: { ru: "Интерфейс", en: "View" },
    file: "ui.tsx",
    code: 'plugin("example.scratchpad", "save", { body: "Hello", revision: 0 })',
    ru: "Нажатие Save отправляет текст и последнюю прочитанную ревизию на выбранный компьютер.",
    en: "Save sends the text and the last revision the view read to the selected computer.",
  },
  {
    label: { ru: "Проверка", en: "Checks" },
    file: "plugin.json",
    code: '"viewPermissions": ["rpc:example.scratchpad/load", "rpc:example.scratchpad/save"]',
    ru: "Core, ядро приложения, проверяет версию, право вызвать save и поля запроса.",
    en: "Core, the part of the app that runs plugins, checks the version, permission to call save and input fields.",
  },
  {
    label: { ru: "Запись", en: "Write" },
    file: "server.ts",
    code: 'ctx.values.set({ scope: "profile", key: "note", value: "Hello", expectedRevision: 0 })',
    ru: "Обработчик проверяет текст и вызывает хранилище через SDK. Для записи нужно право values.own.",
    en: "The handler validates the text and asks the SDK to store it. This write requires values.own.",
  },
  {
    label: { ru: "Ответ", en: "Result" },
    file: "server.ts → ui.tsx",
    code: '{ "value": "Hello", "revision": 1 }',
    ru: "Первая запись возвращает ревизию 1. Если ключ уже занят, Core отклонит запись с ревизией 0.",
    en: "The first write returns revision 1. If the key already exists, Core rejects the write at revision 0.",
  },
];

export function RequestPath({ lang }: { lang: "ru" | "en" }) {
  const [index, select] = useState(0);
  const step = steps[index];
  return (
    <div className="request-path not-prose">
      <div className="request-steps">
        {steps.map(({ label }, i) => (
          <button
            type="button"
            key={label.en}
            aria-pressed={i === index}
            onClick={() => select(i)}
          >
            {label[lang]}
          </button>
        ))}
      </div>
      <div aria-live="polite" aria-atomic="true" className="request-detail">
        <span>{step.file}</span>
        <code>{step.code}</code>
        <p>{step[lang]}</p>
      </div>
    </div>
  );
}
