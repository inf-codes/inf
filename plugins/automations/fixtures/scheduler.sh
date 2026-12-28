# App-server wire replay. All model outputs are fixed fixture values.
read -r _ || exit 1
echo '{"id":1,"result":{"userAgent":"inf_codes/0.180.0 (fixture)"}}'
read -r _ && read -r config || exit 2
case "$config" in *config/read*) ;; *) exit 6 ;; esac
echo '{"id":2,"result":{"config":{"apps":null}}}'
read -r snapshot || exit 7
case "$snapshot" in *app/installed*) ;; *) exit 25 ;; esac
# One known scheduler and an incomplete entry force a scoped refresh.
echo '{"id":3,"result":{"apps":[{"id":"fixture","runtimeName":"automations"},{"id":"opaque","runtimeName":null}]}}'
read -r status || exit 26
case "$status" in *mcpServerStatus/list*'"serverName":"codex_apps"'*) ;; *) exit 3 ;; esac
echo '{"id":4,"result":{"nextCursor":"page2","data":[{"name":"unrelated","tools":{"automations_create":{}}}]}}'
read -r page || exit 4
case "$page" in *'"cursor":"page2"'*) ;; *) exit 5 ;; esac
echo '{"id":5,"result":{"data":[{"name":"codex_apps","tools":{"automations_create":{"_meta":{"connector_id":"fixture","connector_name":""}},"automations_update":{"_meta":{"connectorId":"fixture"}},"automations_help":{},"notes_create":{}}}]}}'
read -r open || exit 8
for field in '"features.in_app_local_automation":false' '"apps.fixture.tools":{' '"automations_create":{"enabled":false}' '"automations_update":{"enabled":false}' '"_update":{"enabled":false}'; do
  case "$open" in *"$field"*) ;; *) exit 9 ;; esac
done
case "$open" in *'apps.fixture.enabled'*|*'automations_help'*|*'notes_create'*) exit 10 ;; esac
case "$open" in *gpt-5.5*) thread=old ;; *) thread="native-$INF_CODES_AGENT_CHAT" ;; esac
printf '{"id":6,"result":{"thread":{"id":"%s"}}}\n' "$thread"
read -r verify || exit 27
case "$verify" in *app/installed*'"threadId":"'"$thread"'"'*) ;; *) exit 28 ;; esac
echo '{"id":7,"result":{"apps":[{"runtimeName":"automations","id":"fixture","enabled":true,"callable":true}]}}'
read -r turn || exit 11
echo '{"id":8,"result":{"turn":{"id":"current"}}}'
offer() {
  printf '{"id":9,"method":"item/tool/call","params":{"threadId":"%s","turnId":"current","namespace":null,"tool":"propose_automation","callId":"offer","arguments":%s}}\n' "$thread" "$1"
  read -r reply || exit 12
  case "$reply" in *awaiting_user_confirmation*) ;; *) exit 13 ;; esac
  answer='"Review and confirm in Inf."'
}
case "$turn" in
  *"Review the previous greeting only"*)
    case "$open$turn" in *propose_automation*) exit 21 ;; esac
    case "$turn" in *additionalContext*"Scheduling is disabled"*) ;; *) exit 22 ;; esac
    printf '{"id":9,"method":"item/tool/call","params":{"threadId":"%s","turnId":"current","tool":"propose_automation","callId":"stale","arguments":%s}}\n' "$thread" '%GREETING%'
    read -r reply || exit 23
    case "$reply" in *'"success":false'*) ;; *) exit 24 ;; esac
    answer='%FALLBACK%' ;;
  *"Inspect the example only"*)
    case "$open$turn" in *propose_automation*) exit 14 ;; esac
    answer='"genui {\"display_automation\":{\"automation_id\":\"Automation_Synthetic\"}}"' ;;
  *"In two minutes send"*)
    if test "$thread" = old; then
      case "$open" in *thread/resume*) ;; *) exit 15 ;; esac
      case "$turn" in *additionalContext*propose_automation*) ;; *) exit 16 ;; esac
      answer='%FALLBACK%'
    else
      case "$open" in *'"deferLoading":false'*'"name":"propose_automation"'*) ;; *) exit 17 ;; esac
      offer '%GREETING%'
    fi ;;
  *"Reply here with exactly"*)
    case "$open$turn" in *propose_automation*|*dynamicTools*) exit 18 ;; esac
    case "$turn" in *additionalContext*"scheduled inf.codes step"*) ;; *) exit 19 ;; esac
    answer='%WORD%' ;;
  *"every weekday"*) offer '%PIPELINE%' ;;
  *"Review the example build"*) answer='"Checked"' ;;
  *"Report the result"*) answer='"Reported"' ;;
  *) exit 20 ;;
esac
printf '{"method":"item/agentMessage/delta","params":{"threadId":"%s","turnId":"current","itemId":"message","delta":%s}}\n' "$thread" "$answer"
printf '{"method":"turn/completed","params":{"threadId":"%s","turn":{"id":"current","status":"completed"}}}\n' "$thread"
