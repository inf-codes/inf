# Only fixed replies are written. No payload from the test is evaluated.
read -r _ || exit 1
echo '{"id":1,"result":{"protocolVersion":1,"agentCapabilities":{"loadSession":true}}}'
read -r method || exit 2
case "$method" in
  *session/load*)
    printf '%s\n' '{"method":"session/update","params":{"sessionId":"fixture","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":%BLOCK%}}}}'
    ;;
  *session/new*) ;;
  *) exit 3 ;;
esac
echo '{"id":2,"result":{"sessionId":"fixture","models":{"currentModelId":"fixture-model","availableModels":[{"modelId":"fixture-model","name":"Fixture"}]}}}'
read -r user || exit 4
reason=end_turn
case "$user" in
  *"scheduled inf.codes step"*)
    case "$user" in *propose_automation*) exit 5 ;; esac
    case "$user" in
      *"truncated answer"*) reason=max_tokens ;;
    esac
    ;;
  *"disabled session"*)
    case "$user" in *propose_automation*) exit 6 ;; esac
    ;;
  *propose_automation*) ;;
  *) exit 7 ;;
esac
case "$user" in
  *"a quote"*) text='%QUOTE%' ;;
  *"copied user"*) text='"Plain answer"' ;;
  *) text='%BLOCK%' ;;
esac
printf '{"method":"session/update","params":{"sessionId":"fixture","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":%s}}}}\n' "$text"
printf '{"id":3,"result":{"stopReason":"%s"}}\n' "$reason"
