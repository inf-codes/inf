# A text-only provider for direct Claude and all bridge transports.
read -r setup || exit 1
case "$setup" in
  *control_request*)
    echo '{"type":"control_response","response":{"request_id":"1","subtype":"success","response":{}}}'
    read -r turn || exit 2
    open= ;;
  *)
    echo '{"id":1,"result":{"protocolVersion":2,"capabilities":{"grammarVersions":[3,3]}}}'
    read -r open || exit 3
    echo '{"id":2,"result":{"providerThreadId":"fixture"}}'
    read -r turn || exit 4
    for field in '"promptMode":"plan"' '"sessionOptions":{"verbosity":"low"}' '"model":"fixture-model"' '"permissionMode":"accept-edits"'; do
      case "$turn" in *"$field"*) ;; *) exit 5 ;; esac
    done ;;
esac
# The ACP launch spec echoes this script in escaped arguments. Split the
# match strings so the script itself can never satisfy a content assertion.
case "$open$turn" in
  *"scheduled inf.codes ""step"*)
    case "$open$turn" in *"propose_""automation"*|*'"dynamicTools"'*) exit 6 ;; esac
    case "$open$turn" in *thread/resume*|*'"session_id":"fixture"'*) ;; *) exit 7 ;; esac
    text='"Checked"' ;;
  *"inf.codes Auto""mations"*)
    case "$open$turn" in *"propose_""automation"*) ;; *) exit 8 ;; esac
    text='%BLOCK%' ;;
  *) exit 9 ;;
esac
if test -n "$open"; then
  printf '{"method":"thread/delta","params":{"deltas":[{"kind":"item.textDelta","channel":"agentMessage","text":%s},{"kind":"turn.boundary","status":"completed"}]}}\n' "$text"
else
  printf '{"type":"result","subtype":"success","session_id":"fixture","result":%s}\n' "$text"
fi
