import { useTranslation } from "@inf.codes/i18n";
import {
  type Dispatch,
  isObject,
  type Json,
  type Plugin,
  type PluginContext,
  useSettings,
} from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@inf.codes/ui/components/dropdown-menu";
import { Bell, BellOff, Settings2 } from "@inf.codes/ui/components/icons";
import { toast } from "@inf.codes/ui/components/toast";
import { useContext, useEffect, useMemo, useState } from "react";
import { groupScopes } from "../groups";
import { ToolMenu } from "../workbench/activity";
import { useChatNavigation } from "../workbench/context";
import { Delivery } from "./delivery";
import en from "./locales/en.json";
import ru from "./locales/ru.json";
import {
  canOpen,
  isLevel,
  type Level,
  levels,
  messageError,
  pluginId,
  settings,
} from "./model";
import { NotificationSettings } from "./settings";

function ruleOf(value: Json) {
  if (!isObject(value) || !isLevel(value.own) || !isLevel(value.effective))
    return;
  return {
    own: value.own,
    effective: value.effective,
    limited: !!value.limitedBy,
  };
}

function Menu({
  nodeId,
  chatId,
  dispatch,
  online,
  configuration,
  rules,
  level,
}: {
  nodeId: string;
  chatId: string;
  dispatch: Dispatch;
  online: boolean;
  configuration: Json;
  rules: Json;
  level: Level;
}) {
  const { t } = useTranslation(pluginId);
  const { openSettings } = useSettings();
  const compact = useContext(ToolMenu) !== null;
  const [rule, setRule] = useState<ReturnType<typeof ruleOf>>();
  const [saving, save] = useState(false);
  const [error, fail] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!online || saving || !configuration || !rules) return;
    let live = true;
    void dispatch(nodeId, {
      plugin: pluginId,
      action: "chat",
      payload: { chatId },
    })
      .then((result) => {
        if (!live) return;
        const next = ruleOf(result);
        setRule(next);
        fail(!next);
      })
      .catch(() => {
        if (live) fail(true);
      });
    return () => {
      live = false;
    };
  }, [nodeId, chatId, dispatch, online, configuration, rules, saving]);

  async function change(next: string) {
    if (saving || !online || next === level || !isLevel(next)) return;
    save(true);
    try {
      const result = ruleOf(
        await dispatch(nodeId, {
          plugin: pluginId,
          action: "chat",
          payload: { chatId, level: next },
        }),
      );
      if (!result) throw Error("outcome_unknown");
      setRule(result);
    } catch (reason) {
      toast.add({ type: "error", title: t(messageError(reason)) });
    } finally {
      save(false);
    }
  }

  const effective = rule?.effective ?? level;
  const Icon = effective === "muted" ? BellOff : Bell;
  const current = t(`levels.${effective}`);
  const label = t("chatTitle");
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            aria-label={label}
            title={`${label} · ${current}`}
            variant="ghost"
            size={compact ? "default" : "icon"}
            className={
              compact
                ? "h-auto min-h-11 w-full justify-start gap-3 px-3 py-2 text-left whitespace-normal [overflow-wrap:anywhere]"
                : "size-8 shrink-0 text-muted-foreground enabled:hover:text-foreground pointer-coarse:size-11"
            }
          >
            <Icon aria-hidden="true" className="size-4" />
            {compact && label}
          </Button>
        }
      />
      <DropdownMenuContent
        align="end"
        sideOffset={7}
        className="w-[min(18.5rem,calc(100vw-1rem))] overscroll-contain p-1.5"
      >
        <DropdownMenuGroup>
          <DropdownMenuLabel className="px-2 pt-1.5 pb-1 text-xs text-muted-foreground">
            {label}
          </DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={level}
            onValueChange={(next) => void change(next)}
          >
            {levels.map((item) => (
              <DropdownMenuRadioItem
                key={item}
                value={item}
                closeOnClick
                label={t(`levels.${item}`)}
                disabled={!online || saving}
                className="min-h-8 py-2 pl-2 pr-7 text-(length:--text-ui) pointer-coarse:min-h-11"
              >
                {t(`levels.${item}`)}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          <p
            role="status"
            className="px-2 pt-1 pb-1.5 text-xs leading-5 text-muted-foreground"
          >
            {!online
              ? t("offline")
              : error
                ? t("failed")
                : rule
                  ? t(rule.limited ? "limited" : "effective", {
                      level: current,
                    })
                  : t("loading")}
          </p>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          className="min-h-9 gap-2 text-(length:--text-ui)"
          onClick={() => openSettings(pluginId, "notifications")}
        >
          <Settings2 aria-hidden="true" />
          {t("settings")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ChatNotifications({ state, dispatch }: PluginContext) {
  const { selected } = useChatNavigation();
  const groupOf = useMemo(() => groupScopes(state), [state]);
  if (!selected || selected.subagent) return null;
  const { nodeId, id } = selected;
  const node = state.nodes[nodeId];
  const plugins = node?.snapshot?.plugins;
  const value = plugins?.[pluginId];
  if (
    !canOpen(plugins?.chats, id) ||
    !isObject(value) ||
    !settings(value) ||
    !isObject(value.levels)
  )
    return null;
  const level = value.levels[id];
  return (
    <Menu
      key={JSON.stringify([groupOf(nodeId), nodeId, id])}
      nodeId={nodeId}
      chatId={id}
      dispatch={dispatch}
      online={node.online}
      level={isLevel(level) ? level : "inherit"}
      configuration={value.settings}
      rules={value.levels}
    />
  );
}

export default {
  id: pluginId,
  optional: true,
  slot: "workbench.tools",
  Component: ChatNotifications,
  contributions: { overlay: Delivery },
  settings: [
    {
      id: "notifications",
      title: { ru: ru.title, en: en.title },
      icon: <Bell aria-hidden="true" />,
      Component: NotificationSettings,
    },
  ],
} satisfies Plugin;
