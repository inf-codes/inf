"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { namespaces } from "@/lib/captions";
import {
  filterReference,
  groups,
  levels,
  sections,
  symbolCount,
} from "@/lib/reference";
import "./reference.css";

const ids = new Set(
  groups.flatMap((group) => group.entries.map(({ id }) => id)),
);

export function Reference({ lang }: { lang: "ru" | "en" }) {
  const en = lang === "en";
  const [query, setQuery] = useState("");
  const [section, setSection] = useState("");
  const [channel, setChannel] = useState("");
  const [destination, jumpTo] = useState("");
  useEffect(() => {
    // Next.js navigates between search results with pushState, which can
    // change the fragment without firing a native hashchange event.
    function findSymbol() {
      const id = location.hash.slice(1);
      if (!ids.has(id)) return;
      if (!document.getElementById(id)) {
        setQuery("");
        setSection("");
        setChannel("");
      }
      jumpTo(id);
    }
    const navigation = (window as Window & { navigation?: EventTarget })
      .navigation;
    findSymbol();
    window.addEventListener("hashchange", findSymbol);
    navigation?.addEventListener("currententrychange", findSymbol);
    return () => {
      window.removeEventListener("hashchange", findSymbol);
      navigation?.removeEventListener("currententrychange", findSymbol);
    };
  }, []);
  useEffect(() => {
    if (!destination) return;
    const target = document.getElementById(destination);
    if (target instanceof HTMLDetailsElement) {
      target.open = true;
      target.scrollIntoView({ block: "start" });
    }
    jumpTo("");
  }, [destination]);
  const { matches, count } = filterReference(query, section, channel);
  const language = en ? 1 : 0;

  return (
    <div className="not-prose api">
      <div className="api-filters" id="api-search">
        <label>
          {en ? "Task, name or permission" : "Задача, имя или право"}
          <input
            type="search"
            placeholder={en ? "Read a file" : "Прочитать файл"}
            autoComplete="off"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <label>
          {en ? "Section" : "Раздел"}
          <select
            value={section}
            onChange={(e) => {
              setSection(e.target.value);
              if (
                e.target.value !== "ctx" &&
                !e.target.value.startsWith("ctx.")
              )
                setChannel("");
            }}
          >
            <option value="">{en ? "All sections" : "Все разделы"}</option>
            <optgroup label="PluginContext">
              <option value="ctx">
                {en ? "All server methods" : "Все методы сервера"}
              </option>
              {Object.entries(namespaces).map(([namespace, title]) => (
                <option key={namespace} value={`ctx.${namespace}`}>
                  {title[language]} · ctx.{namespace}
                </option>
              ))}
            </optgroup>
            <optgroup label={en ? "Module exports" : "Экспорты модулей"}>
              {Object.entries(sections)
                .filter(([key]) => key !== "ctx")
                .map(([key, title]) => (
                  <option key={key} value={key}>
                    {title}
                  </option>
                ))}
            </optgroup>
          </select>
        </label>
        <label>
          {en ? "Server access" : "Доступ сервера"}
          <select
            value={channel}
            onChange={(e) => {
              setChannel(e.target.value);
              if (e.target.value && !section.startsWith("ctx."))
                setSection("ctx");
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
          {en ? "Results" : "Найдено"} {count} / {symbolCount}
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
      {!count && (
        <p>
          {en
            ? "Try a shorter name or reset the filters."
            : "Сократите запрос или сбросьте фильтры."}
        </p>
      )}
      {matches.map(({ key, section, title, entries }) => (
        <section key={key} aria-labelledby={`api-${key}`}>
          <h2 id={`api-${key}`}>
            {title[language]}
            {section === "ctx" && <code>{key}</code>}
          </h2>
          {entries.map(({ name, signature, policy, id, guide, label }) => (
            <details key={id} id={id}>
              <summary>
                <code>{name}</code>
                <span>{label[language]}</span>
              </summary>
              <div className="api-body">
                {policy && (
                  <div className="api-permission">
                    <span>
                      {en ? "Minimum access" : "Минимальный доступ"} ·{" "}
                      {levels[policy[0]][lang]}
                    </span>
                    {policy[1] !== "—" && <code>{policy[1]}</code>}
                  </div>
                )}
                <pre dir="ltr">
                  <code>{signature}</code>
                </pre>
                <div>
                  <Link href={`${en ? "/en" : ""}${guide}`}>
                    {en ? "Usage and restrictions" : "Примеры и ограничения"}
                  </Link>
                  <a href="#api-search">
                    {en ? "Back to filters" : "К фильтрам"}
                  </a>
                  <a href={`#${id}`}>{en ? "Permalink" : "Прямая ссылка"}</a>
                </div>
              </div>
            </details>
          ))}
        </section>
      ))}
    </div>
  );
}
