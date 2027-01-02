import type api from "./api.generated.json";

type Caption = readonly [ru: string, en: string];
type Names = {
  [K in keyof typeof api]: keyof (typeof api)[K];
}[keyof typeof api];
type Namespace<T> = T extends `ctx.${infer Group}.${string}` ? Group : never;

// Read in this order in the reference. "turns" is the caller API, "turn" is
// the provider's context inside one request.
export const namespaces = {
  rpc: ["Вызовы методов", "RPC methods"],
  runtime: ["Сеанс плагина", "Plugin session"],
  peers: ["Связанные компьютеры", "Paired computers"],
  values: ["Значения и ревизии", "Values and revisions"],
  db: ["Таблицы SQLite", "SQLite tables"],
  projects: ["Проекты", "Projects"],
  workspaces: ["Рабочие области", "Workspaces"],
  chats: ["Чаты", "Chats"],
  messages: ["Сообщения", "Messages"],
  turns: ["Запросы к агенту", "Agent requests"],
  files: ["Файлы", "Files"],
  git: ["Репозиторий Git", "Git repository"],
  jobs: ["Фоновые задания", "Background jobs"],
  http: ["HTTP-запросы", "HTTP requests"],
  secrets: ["Секреты", "Secrets"],
  lan: ["Локальная сеть", "Local network"],
  process: ["Процессы", "Processes"],
  providers: ["Провайдеры", "Providers"],
  tools: ["Инструменты", "Tools"],
  turn: ["Работа внутри хода", "Inside a running turn"],
} satisfies Record<Namespace<keyof typeof api.ctx>, Caption>;

export const captions = {
  "ctx.peers.list": ["Найти связанные компьютеры", "Find paired computers"],
  "ctx.peers.call": [
    "Вызвать этот же плагин на другом компьютере",
    "Call the same plugin on another computer",
  ],
  "ctx.peers.register": [
    "Обработать вызов со связанного компьютера",
    "Handle a call from a paired computer",
  ],
  "ctx.rpc.handle": [
    "Зарегистрировать обработчик метода",
    "Register an RPC handler",
  ],
  "ctx.rpc.call": [
    "Вызвать метод другого плагина",
    "Call another plugin's method",
  ],
  "ctx.runtime.sessionId": [
    "Получить ID текущего запуска плагина",
    "Read the current plugin session ID",
  ],
  "ctx.values.get": [
    "Прочитать значение ключа и его ревизию",
    "Read a value and its revision",
  ],
  "ctx.values.set": [
    "Сохранить значение ключа, например заметку",
    "Save a value such as a note",
  ],
  "ctx.db.get": [
    "Прочитать первую строку запроса SQLite",
    "Read the first row of a SQLite query",
  ],
  "ctx.db.all": [
    "Получить все строки запроса SQLite",
    "Get all rows of a SQLite query",
  ],
  "ctx.db.run": [
    "Выполнить одну запись в SQLite",
    "Run one SQLite write statement",
  ],
  "ctx.db.batch": [
    "Объединить несколько записей SQLite в транзакцию",
    "Write multiple SQLite statements in one transaction",
  ],
  "ctx.projects.list": ["Получить список проектов", "List projects"],
  "ctx.projects.create": [
    "Добавить проект по пути к папке",
    "Add a project from a folder path",
  ],
  "ctx.projects.scratch": [
    "Создать проект без исходного репозитория",
    "Start a project without an existing repository",
  ],
  "ctx.workspaces.list": [
    "Получить список рабочих областей",
    "List workspaces",
  ],
  "ctx.workspaces.attach": [
    "Подключить существующую папку к проекту",
    "Attach an existing directory to a project",
  ],
  "ctx.workspaces.create": [
    "Создать рабочую область в отдельном Git worktree",
    "Create a workspace in a separate Git worktree",
  ],
  "ctx.chats.get": ["Найти чат по ID", "Look up one chat by ID"],
  "ctx.chats.list": [
    "Получить список чатов во всех областях или в одной",
    "List chats across workspaces or in one workspace",
  ],
  "ctx.chats.create": [
    "Создать чат или дочернюю беседу",
    "Create a chat or a child conversation",
  ],
  "ctx.chats.rename": ["Переименовать чат", "Rename a chat"],
  "ctx.chats.update": [
    "Закрепить, архивировать, восстановить или удалить чат",
    "Pin, archive, restore or delete a chat",
  ],
  "ctx.chats.fork": [
    "Скопировать чат до выбранного ответа",
    "Copy a chat through a selected reply",
  ],
  "ctx.messages.list": ["Прочитать сообщения чата", "Read messages in a chat"],
  "ctx.messages.page": [
    "Загрузить страницу истории вместе с ходами",
    "Read a page of history with its turns",
  ],
  "ctx.messages.forward": [
    "Переслать сообщение в другой чат",
    "Forward a message to another chat",
  ],
  "ctx.turns.start": [
    "Отправить задачу агенту в свободный чат",
    "Send a request to an agent in an idle chat",
  ],
  "ctx.turns.get": [
    "Проверить состояние хода по ID",
    "Check a turn's status by ID",
  ],
  "ctx.turns.last": [
    "Найти последний ход чата",
    "Find the last turn in a chat",
  ],
  "ctx.turns.queue": [
    "Отправить задачу или поставить её в очередь",
    "Send a request or queue it for later",
  ],
  "ctx.turns.queued": [
    "Посмотреть очередь запросов чата",
    "List queued chat requests",
  ],
  "ctx.turns.dequeue": [
    "Снять запрос с очереди",
    "Remove a request from the queue",
  ],
  "ctx.turns.attachments": [
    "Прочитать вложения запроса или ответа",
    "Read input or output attachments",
  ],
  "ctx.turns.stageAttachment": [
    "Загрузить часть вложения перед отправкой",
    "Stage one attachment chunk before sending",
  ],
  "ctx.turns.steer": [
    "Передать уточнение работающему агенту",
    "Send instructions during an active turn",
  ],
  "ctx.turns.respond": [
    "Ответить на вопрос агента",
    "Respond to an agent interaction",
  ],
  "ctx.turns.cancel": ["Отменить ход", "Cancel a turn"],
  "ctx.turns.retry": [
    "Повторить прерванный, отменённый или неудачный ход",
    "Retry an interrupted, cancelled or failed turn",
  ],
  "ctx.files.list": [
    "Получить список файлов в каталоге",
    "List files in a directory",
  ],
  "ctx.files.read": [
    "Прочитать файл и получить ревизию",
    "Read a file and its revision",
  ],
  "ctx.files.write": [
    "Сохранить файл после проверки ревизии",
    "Save a file after checking its revision",
  ],
  "ctx.git.branch": ["Узнать текущую ветку Git", "Get the current Git branch"],
  "ctx.git.origin": [
    "Узнать хост и путь удалённого репозитория",
    "Read the remote repository host and path",
  ],
  "ctx.git.history": [
    "Посмотреть коммиты и ветки",
    "List commits and branches",
  ],
  "ctx.git.status": ["Найти изменённые файлы", "List changed files"],
  "ctx.git.diff": ["Посмотреть изменения в коде", "Read a Git diff"],
  "ctx.jobs.register": [
    "Зарегистрировать обработчик задания",
    "Register a job worker",
  ],
  "ctx.jobs.next": [
    "Вычислить следующий запуск по расписанию",
    "Calculate the next scheduled time",
  ],
  "ctx.jobs.list": [
    "Получить список расписаний и запусков",
    "List schedules and runs",
  ],
  "ctx.jobs.run": ["Запустить задание вручную", "Run a job manually"],
  "ctx.jobs.enqueue": [
    "Назначить запуск на определённое время",
    "Schedule a run for a specific time",
  ],
  "ctx.jobs.pause": [
    "Приостановить или возобновить расписание",
    "Pause or resume a schedule",
  ],
  "ctx.jobs.cancel": ["Отменить запуск по ID", "Cancel a job run by ID"],
  "ctx.http.request": [
    "Отправить HTTPS-запрос на разрешённый адрес",
    "Send an HTTPS request to a declared endpoint",
  ],
  "ctx.secrets.status": [
    "Проверить, задан ли секрет",
    "Check whether a secret is configured",
  ],
  "ctx.lan.status": [
    "Проверить состояние локального ретранслятора",
    "Read the local relay status",
  ],
  "ctx.lan.configure": [
    "Включить или отключить локальный ретранслятор",
    "Enable or disable the local relay",
  ],
  "ctx.process.run": [
    "Запустить объявленную операцию и дождаться результата",
    "Run a declared operation and wait for its result",
  ],
  "ctx.process.spawn": [
    "Запустить процесс с потоком событий",
    "Start a process with an event stream",
  ],
  "ctx.providers.list": [
    "Узнать, какие провайдеры подключены и настроены",
    "List providers and their configuration status",
  ],
  "ctx.providers.register": [
    "Зарегистрировать провайдера агента",
    "Register an agent provider",
  ],
  "ctx.tools.register": [
    "Зарегистрировать обработчик инструмента",
    "Register a tool handler",
  ],
  "ctx.turn.history": [
    "Прочитать историю этого провайдера в текущем чате",
    "Read this provider's history in the current chat",
  ],
  "ctx.turn.skills": [
    "Получить навыки текущего хода",
    "Read the skills selected for this turn",
  ],
  "ctx.turn.tools": [
    "Получить инструменты текущего хода",
    "List tools available for this turn",
  ],
  "ctx.turn.callTool": [
    "Вызвать инструмент в текущем ходе",
    "Invoke a tool during the turn",
  ],
  "ctx.turn.ask": [
    "Задать пользователю один вопрос",
    "Ask the user a question",
  ],
  "ctx.turn.askForm": [
    "Показать форму с несколькими вопросами",
    "Present a form with multiple questions",
  ],
  "ctx.turn.delta": [
    "Передать часть текстового ответа",
    "Stream a text fragment",
  ],
  "ctx.turn.report": [
    "Обновить модель, расход контекста или действие агента",
    "Report model, usage or agent activity",
  ],
  "ctx.turn.image": ["Добавить изображение в ответ", "Add an image to a reply"],
  "ctx.turn.steered": [
    "Подтвердить или отклонить уточнение",
    "Acknowledge or reject a steering request",
  ],
  Project: [
    "Проект, его имя и расположение",
    "Project identity, name and location",
  ],
  Workspace: [
    "Папка проекта или рабочее дерево Git",
    "Project directory or Git worktree",
  ],
  Chat: [
    "Карточка чата и его текущая ревизия",
    "Chat metadata and current revision",
  ],
  Message: [
    "Текст, роль и связь сообщения с ходом",
    "Message text, role and associated turn",
  ],
  Attachment: ["Вложенный файл или изображение", "Attached file or image"],
  Activity: [
    "Действие агента и состояние выполнения",
    "An agent action and its status",
  ],
  Question: [
    "Вопрос формы и варианты ответа",
    "Form question and available choices",
  ],
  Subagent: ["Сведения о дочернем агенте", "Subagent details"],
  Turn: [
    "Запрос, состояние работы и результат агента",
    "Agent request, execution state and result",
  ],
  FileContents: [
    "Текст файла и ревизия для следующей записи",
    "File text and revision for the next edit",
  ],
  FileEdit: [
    "Новый текст и ожидаемая ревизия файла",
    "Replacement text and expected file revision",
  ],
  FileEntry: [
    "Файл или папка в списке каталога",
    "File or folder in a directory listing",
  ],
  GitChange: [
    "Состояние изменённого пути в Git",
    "Status of a changed path in Git",
  ],
  GitDiff: [
    "Разница между версиями файла",
    "Differences between file versions",
  ],
  WorkspacePath: [
    "Рабочая область и путь внутри неё",
    "Workspace ID and relative path",
  ],
  HttpRequest: [
    "Параметры запроса к объявленному адресу",
    "Request to a declared endpoint",
  ],
  HttpResponse: ["Ответ на HTTP-запрос", "Response to an HTTP request"],
  NativeOperation: [
    "Программа и имя объявленной операции",
    "Program and declared operation name",
  ],
  NativeResult: [
    "Результат завершившейся операции",
    "Result of a finished operation",
  ],
  NativeStream: [
    "События запущенного процесса и управление им",
    "Running process events and controls",
  ],
  attachmentValue: [
    "Передать содержимое вложения в процесс",
    "Stream an attachment into a process field",
  ],
  attachmentPath: [
    "Передать процессу путь к копии вложения",
    "Pass a read-only attachment path to a process",
  ],
  UploadedAttachment: [
    "Ссылка на загруженное вложение",
    "Reference to a staged attachment",
  ],
  ExecutionPeer: [
    "Компьютер для выполнения запроса",
    "Computer available for execution",
  ],
  CompanionFrame: [
    "Входные данные встроенного обработчика",
    "Input to a bundled helper",
  ],
  requestCompanion: ["Вызвать встроенный обработчик", "Call a bundled helper"],
  startCompanion: [
    "Начать интерактивный запрос",
    "Start an interactive helper request",
  ],
  pollCompanion: [
    "Проверить результат запроса",
    "Check an interactive helper request",
  ],
  cancelCompanion: [
    "Отменить интерактивный запрос",
    "Cancel an interactive helper request",
  ],
  WatchPlugins: ["Отслеживать изменения плагинов", "Observe plugin edits"],
  pluginIcon: ["Получить значок плагина", "Get a plugin icon"],
  ComposerActions: [
    "Действия над полем ввода",
    "Actions above the message editor",
  ],
  SecretStatus: [
    "Состояние секрета без его значения",
    "Secret status without exposing the value",
  ],
  Json: ["Значение, которое можно передать в JSON", "A JSON-compatible value"],
  Input: ["Объект аргументов метода", "Object of method arguments"],
  QueuePolicyInput: [
    "Данные для выбора следующего хода",
    "Input for choosing the next turn",
  ],
  QueuePolicyDecision: [
    "Решение обработчика очереди",
    "Result of a queue policy",
  ],
  LanStatus: [
    "Доступность и адрес локального ретранслятора",
    "Local relay availability and address",
  ],
  TurnOptions: [
    "Модель, настройки доступа и вложения хода",
    "Model, access options and attachments",
  ],
  TurnRequest: [
    "Данные для запуска или постановки запроса в очередь",
    "Input to start or queue a turn",
  ],
  ProviderFile: ["Файл, доступный провайдеру", "File available to a provider"],
  ProviderRequest: [
    "Входные данные для запуска агента",
    "Input for an agent run",
  ],
  branchContext: [
    "Подготовить контекст ветки беседы",
    "Prepare context for a conversation branch",
  ],
  ProviderResult: [
    "Состояние выполнения и возможный вопрос",
    "Execution status and optional question",
  ],
  Provider: ["Обработчики провайдера агента", "Agent provider handlers"],
  ProviderSkill: [
    "Навык, доступный провайдеру",
    "A skill available to the provider",
  ],
  ProviderTool: [
    "Описание инструмента для провайдера",
    "A tool definition for the provider",
  ],
  ToolCall: ["Параметры вызова инструмента", "Tool invocation parameters"],
  ToolRequest: [
    "Запрос, который получает обработчик инструмента",
    "Request delivered to a tool handler",
  ],
  ValueKey: ["Ключ значения и его область действия", "Storage key and scope"],
  StoredValue: [
    "Значение и текущая ревизия",
    "Stored value and current revision",
  ],
  SqlValue: [
    "Значение параметра или колонки SQLite",
    "SQLite parameter or column value",
  ],
  Row: ["Одна строка результата SQLite", "One row returned by SQLite"],
  Statement: [
    "SQL-запрос и связанные параметры",
    "SQL statement and bound parameters",
  ],
  RunResult: [
    "Количество изменений и ID вставленной строки",
    "Change count and last inserted row ID",
  ],
  Migration: [
    "Версия схемы и список SQL-команд",
    "Schema version and SQL statements",
  ],
  WorkerInput: [
    "Входные данные фонового задания",
    "Input to a background worker",
  ],
  JobRun: ["Состояние отдельного запуска", "Status of a single job run"],
  Schedule: [
    "Расписание и время следующего запуска",
    "Schedule and next run time",
  ],
  JobList: ["Расписания и история запусков", "Schedules and run history"],
  PluginError: [
    "Вернуть ошибку с кодом и сообщением",
    "Report an error code and message",
  ],
  text: [
    "Прочитать непустую строку из аргументов",
    "Read a nonblank string argument",
  ],
  integer: [
    "Проверить неотрицательное целое число",
    "Validate a nonnegative integer",
  ],
  PluginContext: [
    "Все методы серверного объекта ctx",
    "Methods on the server context object",
  ],
  definePlugin: ["Объявить серверную часть плагина", "Define a plugin server"],
  PluginMetadata: [
    "Сведения о плагине для клиента",
    "Plugin metadata for the client",
  ],
  SkillSummary: ["Имя и краткое описание навыка", "Skill name and summary"],
  PluginRequirement: [
    "Требование к плагину на компьютере",
    "Plugin requirement on a computer",
  ],
  OfficialStatus: [
    "Состояние официальных обновлений",
    "Official update status",
  ],
  Snapshot: [
    "Снимок состояния выбранного компьютера",
    "State snapshot for the selected computer",
  ],
  Transport: [
    "Функция отправки запроса в Core",
    "Function that sends requests to Core",
  ],
  Network: ["Устройства и адреса в сети", "Network devices and addresses"],
  errorMessage: [
    "Получить текст ошибки для интерфейса",
    "Format an error for display",
  ],
  Client: [
    "Подключиться к Core и получать обновления",
    "Connect to Core and receive updates",
  ],
  ViewManifest: ["Условия загрузки интерфейса", "View loading requirements"],
  verifyRelease: [
    "Проверить подпись выпуска интерфейса",
    "Verify a signed view release",
  ],
  LocalViews: [
    "Управлять локальными версиями интерфейсов",
    "Manage local view versions",
  ],
  AppUpdate: ["Статус обновления приложения", "Application update status"],
  BinaryBinding: [
    "Программа и разрешённые локальные операции",
    "Executable and approved local operations",
  ],
  BinaryPackage: [
    "Проверенная сборка для этого компьютера",
    "Pinned package for this computer",
  ],
  BindingReceipt: [
    "Путь, контрольная сумма и ревизия подключения",
    "Path, digest and binding revision",
  ],
  nativeBinaries: [
    "Установить или подключить программу в локальном интерфейсе",
    "Install or connect an executable from a local view",
  ],
  PrivacyPane: ["Раздел системных разрешений macOS", "macOS privacy pane"],
  openPrivacyPane: [
    "Открыть настройки разрешений macOS",
    "Open macOS privacy settings",
  ],
  AppUpdateAction: [
    "Действие с обновлением приложения",
    "Application update action",
  ],
  Area: [
    "Маршруты и история переходов области",
    "Routes and navigation history of an area",
  ],
  PageOutlet: ["Показать страницы области", "Render the pages in an area"],
  PageProps: [
    "Параметры страницы и признак активности",
    "Page parameters and active state",
  ],
  chatSelectionSlot: [
    "Имя слота для выделенного текста",
    "Slot name for selected text",
  ],
  ChatSelectionActions: [
    "Цитата и действия над выделением",
    "Quotation and selection actions",
  ],
  Selection: [
    "Текущий проект, рабочая область и чат",
    "Current project, workspace and chat",
  ],
  AttachmentPreviewProps: [
    "Параметры просмотра вложения",
    "Attachment preview properties",
  ],
  ComposerContext: [
    "Состояние редактора сообщения",
    "Message composer context",
  ],
  View: ["Функция регистрации интерфейса", "View registration function"],
  defineView: ["Объявить интерфейс плагина", "Define a plugin view"],
  SlotInfo: [
    "Имя слота и владельцы компонентов",
    "Slot name and contributing plugins",
  ],
  Registry: ["Зарегистрировать интерфейсы и слоты", "Register views and slots"],
  useCore: [
    "Прочитать состояние и вызвать сервер из React",
    "Read state and call the server from React",
  ],
  useViews: ["Получить доступ к локальным интерфейсам", "Access local views"],
  useLanguage: [
    "Выбрать язык интерфейса в клиенте",
    "Choose the interface language in the host",
  ],
  useI18n: [
    "Читать переводы текущего плагина",
    "Read the current plugin's translations",
  ],
  translator: [
    "Создать функцию перевода для словаря",
    "Create a translation function for a catalog",
  ],
  Translate: [
    "Получить строку по ключу и подставить значения",
    "Look up a message and substitute variables",
  ],
  Catalog: ["Словари плагина по языкам", "A plugin's dictionaries by language"],
  Dictionary: ["Переводы на один язык", "Translations for one language"],
  Variables: [
    "Значения для подстановки в перевод",
    "Values to insert into a translation",
  ],
  useArea: [
    "Открывать страницы и читать текущий маршрут",
    "Open pages and read the active route",
  ],
  useSlotCatalog: ["Получить список слотов", "List slots"],
  useSlotInspection: ["Включить подсветку слотов", "Toggle slot inspection"],
  Slot: [
    "Вывести компоненты в точке расширения",
    "Render components at an extension point",
  ],
  Runtime: ["Смонтировать интерфейс приложения", "Mount the app UI"],
  Icon: ["Показать значок", "Render an icon"],
  baseRoles: ["Обязательные цвета темы", "Required theme color roles"],
  optionalRoles: ["Дополнительные цвета темы", "Optional theme color roles"],
  roles: ["Все роли цветов темы", "All theme color roles"],
  Role: ["Допустимое имя роли цвета", "Valid color role name"],
  Colors: ["Палитра по ролям", "Palette by role"],
  NamedTheme: ["Именованная палитра", "Named palette"],
  SavedTheme: ["Запись темы в библиотеке", "Saved library entry"],
  hex: ["Шаблон шестнадцатеричного цвета", "Hex color pattern"],
  validName: ["Проверить имя темы", "Validate a theme name"],
  validTheme: ["Проверить именованную тему", "Validate a named theme"],
  validSavedTheme: ["Проверить сохранённую тему", "Validate a saved theme"],
  validLibrary: ["Проверить всю библиотеку тем", "Validate the theme library"],
  validColors: ["Проверить набор цветов", "Validate a palette"],
  ThemeProposal: ["Предложение темы от агента", "Theme suggested by an agent"],
  createAcp: [
    "Подключить агента по протоколу ACP",
    "Connect an agent over ACP",
  ],
  providerTools: [
    "Подключить инструменты к провайдеру",
    "Connect tools to a provider",
  ],
} satisfies Record<Names, Caption>;
