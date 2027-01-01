"use client";

import {
  ArrowUpRight,
  Bell,
  Blocks,
  BookOpenText,
  Bot,
  Brain,
  CalendarPlus,
  ChartNoAxesCombined,
  ChevronDown,
  CircleHelp,
  Clock,
  CodeXml,
  Cpu,
  Ellipsis,
  FileText,
  FolderOpen,
  Gauge,
  GitFork,
  Globe,
  Hand,
  type IconComponent,
  Layers,
  ListChecks,
  MessageSquareText,
  MessagesSquare,
  Mic,
  Monitor,
  MonitorSmartphone,
  MousePointer2,
  Package,
  Palette,
  PencilLine,
  Plug,
  Scan,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
  SquareTerminal,
  Wrench,
  X,
} from "@inf.codes/ui/components/icons";
import { providerMark } from "@inf.codes/ui/components/provider-icons";
import { GitHubLogoIcon } from "@radix-ui/react-icons";
import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import valley from "./assets/valley.webp";
import { content, help, type Language } from "./content";
import type { Plugin } from "./plugin-catalog";
import "./plugins.css";

const labels = {
  ru: {
    search: "Поиск плагинов",
    categories: "Категории",
    all: "Все плагины",
    required: "Обязательный",
    install: "Установка",
    build: "Создать плагин",
    source: "Исходный код на GitHub",
    found: "Найдено",
    empty: "Ничего не найдено",
    reset: "Сбросить фильтры",
    clear: "Очистить поиск",
  },
  en: {
    search: "Search plugins",
    categories: "Categories",
    all: "All plugins",
    required: "Required",
    install: "Install guide",
    build: "Build a plugin",
    source: "Source code on GitHub",
    found: "Results",
    empty: "No matching plugins",
    reset: "Clear filters",
    clear: "Clear search",
  },
};

const categories = new Map<string, [string, IconComponent]>([
  ["Agents", ["Агенты", Bot]],
  ["Chats", ["Чаты", MessagesSquare]],
  ["Projects", ["Проекты", FolderOpen]],
  ["Tasks", ["Задачи", ListChecks]],
  ["Workspace", ["Рабочая область", Monitor]],
  ["Developer tools", ["Разработка", CodeXml]],
  ["Community", ["Сообщество", Globe]],
  ["Other", ["Другое", Ellipsis]],
]);

const icons: Record<string, IconComponent> = {
  "ph:bell": Bell,
  "ph:brain": Brain,
  "ph:calendar-plus": CalendarPlus,
  "ph:chart-bar": ChartNoAxesCombined,
  "ph:chat-teardrop-dots": MessageSquareText,
  "ph:chats": MessagesSquare,
  "ph:clock": Clock,
  "ph:cpu": Cpu,
  "ph:desktop": Monitor,
  "ph:devices": MonitorSmartphone,
  "ph:dots-three-circle": Ellipsis,
  "ph:files": FileText,
  "ph:folder-open": FolderOpen,
  "ph:gauge": Gauge,
  "ph:gear": Settings,
  "ph:git-diff": GitFork,
  "ph:git-fork": GitFork,
  "ph:graph": GitFork,
  "ph:hand-palm": Hand,
  "ph:list-checks": ListChecks,
  "ph:microphone": Mic,
  "ph:mouse": MousePointer2,
  "ph:palette": Palette,
  "ph:pencil-line": PencilLine,
  "ph:plug": Plug,
  "ph:plugs-connected": Plug,
  "ph:question": CircleHelp,
  "ph:scan": Scan,
  "ph:sliders-horizontal": SlidersHorizontal,
  "ph:sparkle": Sparkles,
  "ph:terminal-window": SquareTerminal,
  "ph:wifi-high": Globe,
  "ph:wrench": Wrench,
};

function PluginIcon({ plugin }: { plugin: Plugin }) {
  const Icon = icons[plugin.icon ?? ""] ?? Package;
  return (
    <span className="plugin-icon" aria-hidden="true">
      {plugin.icon === "ph:github-logo" ? (
        <GitHubLogoIcon />
      ) : (
        (providerMark(plugin.id) ?? <Icon />)
      )}
    </span>
  );
}

export function Plugins({
  lang,
  plugins,
}: {
  lang: Language;
  plugins: Plugin[];
}) {
  const t = labels[lang];
  const docs = help + (lang === "en" ? "/en" : "");
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [category, select] = useState("");
  const [shortcut, setShortcut] = useState("Ctrl K");
  useEffect(() => {
    if (navigator.platform.includes("Mac")) setShortcut("⌘ K");
    function onKey(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.code === "KeyK") {
        event.preventDefault();
        input.current?.focus();
        input.current?.select();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function categoryName(key: string) {
    if (!key) return t.all;
    return lang === "ru" ? (categories.get(key)?.[0] ?? key) : key;
  }
  const words = query.trim().toLowerCase().split(/\s+/);
  const matches = plugins.filter((plugin) => {
    const text = [
      plugin.name,
      plugin.id,
      plugin.description,
      plugin.category,
      categoryName(plugin.category),
    ]
      .join(" ")
      .toLowerCase();
    return words.every((word) => text.includes(word));
  });
  const results = matches.filter(
    (plugin) => !category || plugin.category === category,
  );
  const keys = new Set(plugins.map((plugin) => plugin.category));
  const filters = [
    "",
    ...Array.from(categories.keys()).filter((key) => keys.has(key)),
    ...Array.from(keys).filter((key) => !categories.has(key)),
  ].map((key) => ({
    key,
    label: categoryName(key),
    Icon: key ? (categories.get(key)?.[1] ?? Layers) : Blocks,
    count: key
      ? matches.filter((plugin) => plugin.category === key).length
      : matches.length,
  }));

  function clearSearch() {
    setQuery("");
    input.current?.focus();
  }

  function filterBy(key: string) {
    select(key);
    if (list.current && list.current.getBoundingClientRect().top < 0)
      list.current.scrollIntoView({ block: "start", behavior: "instant" });
  }

  return (
    <>
      <div className="plugin-hero">
        <Image
          src={valley}
          alt=""
          className="plugin-valley"
          loading="eager"
          fetchPriority="high"
        />
        <h1>{content[lang].plugins}</h1>
        <div className="plugin-search">
          <Search size={21} />
          <input
            ref={input}
            type="search"
            aria-label={t.search}
            aria-controls="plugin-results"
            aria-keyshortcuts="Control+k Meta+k"
            placeholder={t.search}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query ? (
            <button type="button" aria-label={t.clear} onClick={clearSearch}>
              <X size={18} />
            </button>
          ) : (
            <kbd>{shortcut}</kbd>
          )}
        </div>
      </div>
      <div className="plugin-browser frame">
        <aside aria-label={t.categories}>
          <fieldset className="plugin-filters" aria-label={t.categories}>
            {filters.map(({ key, label, count, Icon }) => (
              <button
                type="button"
                key={key}
                aria-pressed={category === key}
                aria-controls="plugin-results"
                onClick={() => filterBy(key)}
              >
                <Icon size={19} />
                {label}
                <span>{count}</span>
              </button>
            ))}
          </fieldset>
          <div className="plugin-select">
            <select
              aria-label={t.categories}
              value={category}
              onChange={(event) => filterBy(event.target.value)}
            >
              {filters.map(({ key, label, count }) => (
                <option key={key} value={key}>
                  {label} ({count})
                </option>
              ))}
            </select>
            <ChevronDown size={16} />
          </div>
          <a className="guide" href={`${docs}/plugins`}>
            <BookOpenText size={18} />
            {t.install}
            <ArrowUpRight size={15} />
          </a>
          <a className="guide" href={`${docs}/quickstart`}>
            <CodeXml size={18} />
            {t.build}
            <ArrowUpRight size={15} />
          </a>
        </aside>
        <div ref={list} id="plugin-results">
          <span className="plugin-status" role="status">
            {t.found} {results.length}
          </span>
          {results.length ? (
            <ul className="plugin-grid">
              {results.map((plugin) => (
                <li
                  key={plugin.id}
                  data-category={plugin.category}
                  id={plugin.id}
                >
                  <a
                    className="plugin-card"
                    href={plugin.source}
                    title={`${t.source} · ${plugin.name}`}
                  >
                    <PluginIcon plugin={plugin} />
                    <div>
                      <h2>{plugin.name}</h2>
                      <div className="plugin-meta">
                        {categoryName(plugin.category)}
                        {plugin.version && ` · v${plugin.version}`}
                        {plugin.required && ` · ${t.required}`}
                      </div>
                    </div>
                    <ArrowUpRight size={18} aria-label={t.source} />
                    <p>{plugin.description}</p>
                  </a>
                </li>
              ))}
            </ul>
          ) : (
            <div className="plugin-empty">
              <h2>{t.empty}</h2>
              <button
                type="button"
                onClick={() => {
                  select("");
                  clearSearch();
                }}
              >
                {t.reset}
              </button>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
