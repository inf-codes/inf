"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { access, guides } from "@/lib/access";
import api from "@/lib/api.generated.json";
import "./reference.css";

const sections = {
  ctx: "PluginContext",
  server: "@inf.codes/plugin-sdk/server",
  "ui-runtime": "@inf.codes/ui-runtime",
  tools: "@inf.codes/plugin-sdk/tools",
  acp: "@inf.codes/plugin-sdk/acp",
  themes: "@inf.codes/plugin-sdk/themes",
} as const;
type Section = keyof typeof sections;

const levels = {
  folder: { ru: "Из папки", en: "Folder" },
  community: { ru: "Пакет сообщества", en: "Community" },
  trusted: { ru: "Доверенный", en: "Trusted" },
};
const rows = (Object.keys(sections) as Section[]).flatMap((section) =>
  Object.entries(api[section])
    .sort(([a], [b]) => a.localeCompare(b, "en"))
    .map(([name, signature]) => {
      const policy =
        section === "ctx" ? access[name as keyof typeof access] : null;
      const keywords = [name, policy?.[1], signature].join(" ").toLowerCase();
      const guide =
        section === "ctx"
          ? access[name as keyof typeof access][2]
          : (guides[section] as Record<string, string>)[name];
      const id = section === "ctx" ? name : `${section}-${name}`;
      return { section, name, signature, policy, keywords, id, guide };
    }),
);

export function Reference({ lang }: { lang: "ru" | "en" }) {
  const en = lang === "en";
  const [query, setQuery] = useState("");
  const [section, setSection] = useState("");
  const [channel, setChannel] = useState("");
  useEffect(() => {
    function openSymbol() {
      const target = document.getElementById(location.hash.slice(1));
      if (target instanceof HTMLDetailsElement) {
        target.open = true;
        target.scrollIntoView({ block: "start" });
      }
    }
    openSymbol();
    window.addEventListener("hashchange", openSymbol);
    return () => window.removeEventListener("hashchange", openSymbol);
  }, []);
  const needle = query.trim().toLowerCase();
  const results = rows.filter((entry) => {
    if (section && entry.section !== section) return false;
    if (channel && !entry.policy) return false;
    const level = entry.policy?.[0];
    if (channel === "folder" && level !== "folder") return false;
    if (channel === "community" && level === "trusted") return false;
    return entry.keywords.includes(needle);
  });

  return (
    <div className="not-prose api">
      <div className="api-filters">
        <label>
          {en ? "Symbol, type or permission" : "Имя, тип или разрешение"}
          <input
            type="search"
            placeholder="ctx.chats.list"
            autoComplete="off"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <label>
          {en ? "Module" : "Модуль"}
          <select
            value={section}
            onChange={(e) => {
              setSection(e.target.value);
              if (e.target.value !== "ctx") setChannel("");
            }}
          >
            <option value="">{en ? "All modules" : "Все модули"}</option>
            {Object.entries(sections).map(([key, title]) => (
              <option key={key} value={key}>
                {title}
              </option>
            ))}
          </select>
        </label>
        <label>
          {en ? "Server access" : "Доступ сервера"}
          <select
            value={channel}
            onChange={(e) => {
              setChannel(e.target.value);
              if (e.target.value) setSection("ctx");
            }}
          >
            <option value="">{en ? "No filter" : "Без фильтра"}</option>
            {Object.entries(levels).map(([key, text]) => (
              <option key={key} value={key}>
                {text[lang]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="api-count">
        <span role="status">
          {en ? "Results" : "Найдено"} {results.length} / {rows.length}
        </span>
        {(query || section || channel) && (
          <button
            type="button"
            onClick={() => {
              setQuery("");
              setSection("");
              setChannel("");
            }}
          >
            {en ? "Reset filters" : "Сбросить фильтры"}
          </button>
        )}
      </div>
      {!results.length && (
        <p>
          {en
            ? "Try a shorter name or reset the filters."
            : "Сократите запрос или сбросьте фильтры."}
        </p>
      )}
      {results.map(({ name, signature, section, policy, id, guide }) => (
        <details key={id} id={id}>
          <summary>
            <code>{name}</code>
            <span>{policy ? policy[1] : sections[section]}</span>
          </summary>
          <div className="api-body">
            <div>
              {policy && (
                <span>
                  {en ? "Minimum access" : "Минимальный доступ"} ·{" "}
                  {levels[policy[0]][lang]}
                </span>
              )}
              <Link href={`${en ? "/en" : ""}${guide}`}>
                {en ? "Usage and restrictions" : "Примеры и ограничения"}
              </Link>
              <a href={`#${id}`}>{en ? "Permalink" : "Прямая ссылка"}</a>
            </div>
            <pre dir="ltr">
              <code>{signature}</code>
            </pre>
          </div>
        </details>
      ))}
    </div>
  );
}
