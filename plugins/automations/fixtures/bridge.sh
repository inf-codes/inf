# Fixed wire fixture. Nothing read from stdin is executed.
read -r _ || exit 1
echo '{"id":1,"result":{"protocolVersion":2,"capabilities":{"grammarVersions":[3,3],"fork":"tip"}}}'
read -r open || exit 2
native="native-$INF_CODES_AGENT_CHAT"
case "$open" in
  *thread/fork*) echo '{"id":2,"result":{"providerThreadId":"fork-native"}}'; exit ;;
  *thread/start*) prefix=fresh ;;
  *thread/resume*"$native"*) prefix=resumed ;;
  *) exit 3 ;;
esac
printf '{"id":2,"result":{"providerThreadId":"%s"}}\n' "$native"
read -r start || exit 4
case "$start" in *'"model":"fixture-model"'*) ;; *) exit 5 ;; esac
echo '{"method":"thread/delta","params":{"deltas":[{"kind":"turn.open","providerTurnId":"active"}]}}'
case "$start" in
  *"make a draft"*)
    case "$open" in *'"name":"propose_automation"'*) ;; *) exit 6 ;; esac
    case "$open" in *'"permissionMode":"full"'*) ;; *) exit 7 ;; esac
    tool() {
      printf '{"id":%s,"method":"item/tool/call","params":{"threadId":"%s","providerThreadId":"%s","turnId":"active","tool":"propose_automation","callId":"call%s","arguments":%s}}\n' "$1" "$INF_CODES_AGENT_CHAT" "$native" "$1" "$2"
      read -r reply || exit 8
      case "$reply" in *'"success":'"$3"*) ;; *) exit 9 ;; esac
    }
    tool 10 '{"node":"other","operation":"create"}' false
    tool 11 '%PLAN%' true
    case "$reply" in *awaiting_user_confirmation*) ;; *) exit 10 ;; esac
    tool 12 '%PLAN%' false
    ;;
  *"while disabled"*)
    case "$open" in *propose_automation*|*"inf.codes Automations"*) exit 11 ;; esac
    ;;
  *"hold chat"*) read -r _; exit ;;
  *)
    case "$open" in *"scheduled inf.codes step"*) ;; *) exit 12 ;; esac
    case "$open" in *dynamicTools*|*propose_automation*|*'"full"'*|*'"automatic"'*) exit 13 ;; esac
    case "$open" in *'"permissionMode":"accept-edits"'*) ;; *) exit 14 ;; esac
    case "$start" in
      *"require approval"*)
        printf '{"id":16,"method":"interaction/request","params":{"providerThreadId":"%s","turnId":"active","payload":{"kind":"approval","subject":{"kind":"command","command":"example"},"availableDecisions":["allow_once"]}}}\n' "$native"
        read -r _; exit ;;
      *"block until stopped"*)
        echo '{"method":"thread/delta","params":{"deltas":[{"kind":"item.textDelta","channel":"agentMessage","text":"waiting"}]}}'
        read -r _; exit ;;
      *"break here"*) exit 15 ;;
      *"/example review --dry-run"*) prefix="$prefix-command" ;;
      *"report result"*) test "$prefix" = resumed || exit 16 ;;
    esac
    ;;
esac
printf '{"method":"thread/delta","params":{"deltas":[{"kind":"item.textDelta","channel":"agentMessage","text":"%s"},{"kind":"turn.boundary","status":"completed"}]}}\n' "$prefix"
