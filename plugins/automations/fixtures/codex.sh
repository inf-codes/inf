# Fixed app-server transcript, including the native skill lookup.
read -r _ || exit 1
echo '{"jsonrpc":"2.0","id":1,"result":{}}'
read -r _ && read -r open || exit 2
case "$open" in *'"sandbox":"read-only"'*) ;; *) exit 3 ;; esac
case "$open" in *'"approvalPolicy":"on-request"'*) ;; *) exit 4 ;; esac
echo '{"jsonrpc":"2.0","id":2,"result":{"thread":{"id":"fixture"}}}'
read -r turn || exit 5
id=3
case "$turn" in
  *skills/list*)
    cwd=${turn#*'"cwds":["'}
    cwd=${cwd%%'"'*}
    printf '{"jsonrpc":"2.0","id":3,"result":{"data":[{"cwd":"%s","skills":[{"name":"review","enabled":true,"path":"/fixture/SKILL.md"}]}]}}\n' "$cwd"
    read -r turn || exit 6
    id=4 ;;
esac
printf '{"jsonrpc":"2.0","id":%s,"result":{"turn":{"id":"active"}}}\n' "$id"
case "$turn" in
  *"check later"*)
    case "$open" in *'"name":"propose_automation"'*) ;; *) exit 7 ;; esac
    case "$turn" in *'"type":"skill"'*) ;; *) exit 8 ;; esac
    printf '%s\n' '{"id":10,"method":"item/tool/call","params":{"threadId":"fixture","turnId":"active","tool":"propose_automation","callId":"offer","arguments":%PLAN%}}'
    read -r reply || exit 9
    case "$reply" in *awaiting_user_confirmation*) ;; *) exit 10 ;; esac
    ;;
  *"check now"*)
    case "$open" in *thread/resume*) ;; *) exit 11 ;; esac
    case "$open" in *"scheduled inf.codes step"*) ;; *) exit 12 ;; esac
    case "$open$turn" in *dynamicTools*|*propose_automation*|*'SKILL.md'*) exit 13 ;; esac
    for field in '"effort":"high"' '"serviceTier":"fast"' '"model":"fixture-model"'; do
      case "$turn" in *"$field"*) ;; *) exit 14 ;; esac
    done
    ;;
  *"disabled session"*)
    case "$open" in *thread/resume*) ;; *) exit 15 ;; esac
    case "$open" in *propose_automation*|*"inf.codes Automations"*) exit 16 ;; esac
    ;;
  *) exit 17 ;;
esac
echo '{"method":"item/agentMessage/delta","params":{"threadId":"fixture","turnId":"active","itemId":"message","delta":"Done"}}'
echo '{"method":"turn/completed","params":{"threadId":"fixture","turn":{"id":"active","status":"completed"}}}'
