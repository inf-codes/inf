import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import directory from "../../../plugins-marketplace/marketplace.json";
import index from "../../../plugins-marketplace/official/index.json";
import { type Language, repo } from "./content";

export type Plugin = {
  id: string;
  name: string;
  description: string;
  category: string;
  icon?: string;
  version?: string;
  required?: boolean;
  source: string;
};

type Manifest = Omit<Plugin, "source" | "required"> & {
  optional?: boolean;
  provider?: { optional?: boolean };
};

type Distribution = {
  views: string[];
  servers: { manifest: Manifest }[];
  required: string[];
};

// The directory can include work that has not shipped yet. Read official
// metadata from the published package and keep its executable fields off the page.
export async function loadPlugins(lang: Language, root = process.cwd()) {
  const { format, sha256 } = JSON.parse(index.payload);
  if (format !== "inf.codes.plugins.v1" || !/^[a-f0-9]{64}$/.test(sha256))
    throw new Error("Invalid official plugin index");
  const file = await readFile(
    join(root, "../../plugins-marketplace/official", `${sha256}.json`),
  );
  if (createHash("sha256").update(file).digest("hex") !== sha256)
    throw new Error("Official plugin package does not match the index");
  const { views, servers, required }: Distribution = JSON.parse(
    file.toString(),
  );
  const plugins: Plugin[] = [];
  function add(manifest: Manifest, locked: boolean) {
    const { id, name, category, description, version, icon } = manifest;
    plugins.push({
      id,
      name,
      category,
      version,
      icon,
      required: locked,
      description: lang === "ru" ? (russian[id] ?? description) : description,
      source: `${repo}/tree/main/plugins/${id.slice(4)}`,
    });
  }
  for (const raw of views) {
    // Combined packages wrap the signed view and server under a single ID.
    const envelope = JSON.parse(raw);
    const view = envelope.view ? JSON.parse(envelope.view) : envelope;
    const { manifest } = JSON.parse(view.payload);
    add(manifest, required.includes(manifest.id));
  }
  for (const { manifest } of servers)
    add(manifest, !manifest.optional && !manifest.provider?.optional);

  for (const { id, repository } of directory.plugins) {
    if (id.startsWith("inf.")) continue;
    if (!/^https:\/\/github\.com\/[\w-]+\/[\w.-]+$/.test(repository))
      throw new Error(`Invalid plugin repository for ${id}`);
    plugins.push({
      id,
      name: id,
      category: "Community",
      description: repository.slice("https://".length),
      source: repository,
    });
  }

  return plugins.sort(
    (a, b) => rank(a.id) - rank(b.id) || a.name.localeCompare(b.name, "en"),
  );
}

const featured = [
  "inf.provider-codex",
  "inf.provider-claude",
  "inf.github",
  "inf.tasks-view",
  "inf.computer-use",
  "inf.memory",
];

function rank(id: string) {
  const index = featured.indexOf(id);
  return index < 0 ? featured.length : index;
}

const russian: Record<string, string> = {
  "inf.agent-graph":
    "Показывает на графе, как агенты передают задания и ответы между чатами через Inf Control.",
  "inf.ask-user-question":
    "Позволяет агенту задать вопрос, предложить варианты и продолжить работу после вашего ответа.",
  "inf.automation":
    "Отправляет запросы по расписанию в исходный или новый чат на том же компьютере.",
  "inf.chat-assist":
    "После ответа Codex предлагает, что спросить дальше и как назвать чат.",
  "inf.chat-list":
    "Показывает чаты проекта, их ветки и рабочие деревья в боковой панели.",
  "inf.chat-view":
    "Показывает сообщения и ход работы агента. Позволяет цитировать фрагменты ответов.",
  "inf.composer":
    "Позволяет выбрать агента, найти навык и отправить сообщение в чат.",
  "inf.computer-use":
    "Даёт агенту доступ к выбранному приложению на Mac. Агент может нажимать кнопки и вводить текст.",
  "inf.concurrency-limit":
    "Ограничивает число агентов, которые могут одновременно работать на компьютере.",
  "inf.conversation":
    "Управляет диалогом с агентом. Можно ответить на вопрос или остановить выполнение запроса.",
  "inf.devices":
    "Объединяет телефоны, компьютеры и серверы в одну частную сеть.",
  "inf.dots":
    "Открывает плавающий чат с вашим Dot. Поддерживает звонки и управление Inf с вашего разрешения.",
  "inf.files":
    "Читает и изменяет текстовые файлы проекта, показывает изменения в Git.",
  "inf.files-view": "Открывает дерево файлов проекта и редактор Monaco.",
  "inf.git":
    "Сравнивает ветки и показывает изменения в файлах. Выбранные строки можно добавить в чат.",
  "inf.github":
    "Открывает задачи и пул-реквесты с GitHub. Из них можно запустить агента в нужной копии проекта.",
  "inf.inf-control":
    "Позволяет агентам создавать чаты, делегировать задания и возвращать результаты в исходный чат.",
  "inf.inline-vis":
    "Показывает интерактивные графики, макеты и HTML-отчёты прямо в ответах агента.",
  "inf.local-network":
    "Подключает телефоны и компьютеры друг к другу по доверенной локальной сети.",
  "inf.marketplace":
    "Показывает плагины, их разрешения и доступные обновления для выбранного компьютера.",
  "inf.mcp":
    "Даёт локальным MCP-клиентам доступ к чатам inf.codes для чтения сообщений и отправки ответов.",
  "inf.memory":
    "Сохраняет ваши предпочтения и решения по проекту, чтобы агенты учитывали их в других чатах.",
  "inf.notes":
    "Хранит заметки и позволяет закрепить одну из них для быстрого доступа.",
  "inf.operations":
    "Управляет фоновыми заданиями, общими секретами и доступом между компьютерами.",
  "inf.preferences":
    "Синхронизирует настройки интерфейса на устройствах, подключённых к одному компьютеру.",
  "inf.projects":
    "Открывает репозитории и создаёт для них рабочие области и чаты.",
  "inf.provider-acp":
    "Подключает локального агента по протоколу Agent Client Protocol.",
  "inf.provider-antigravity":
    "Запускает Google Antigravity через локальную утилиту agy по протоколу ACP.",
  "inf.provider-claude":
    "Запускает установленный на компьютере Claude Code для работы в чате.",
  "inf.provider-codex":
    "Подключает чаты inf.codes к локальному серверу Codex на вашем компьютере.",
  "inf.provider-freehand":
    "Подключает Microsoft Freehand к чату с отдельной оболочкой, моделью и историей сеанса.",
  "inf.providers":
    "Находит установленных агентов и позволяет выбрать, с кем начинать новые чаты.",
  "inf.push-notifications":
    "Присылает уведомление, когда агент ждёт ответа, завершил работу или столкнулся с ошибкой.",
  "inf.settings":
    "Позволяет настроить интерфейс, создать тему и выбрать цвета подсветки кода.",
  "inf.slot-overlay":
    "Показывает, куда можно встроить плагин, и позволяет скопировать имена слотов и идентификаторы.",
  "inf.tasks": "Хранит задачи и отслеживает ход их выполнения.",
  "inf.tasks-view":
    "Запускает задачи агентов по расписанию и показывает историю запусков.",
  "inf.theme-assist":
    "Даёт агентам возможность предложить новую цветовую тему для inf.codes прямо в чате.",
  "inf.themes":
    "Открывает доступ к вашим цветовым темам со всех устройств, подключённых к компьютеру.",
  "inf.voice":
    "Преобразует голос в текст и добавляет его в черновик сообщения.",
  "inf.workbench":
    "Управляет расположением панелей, навигацией и местами для расширений в интерфейсе.",
};
