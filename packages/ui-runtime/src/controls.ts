import * as agentActivity from "@inf.codes/ui/agents/agent-activity";
import * as agentCode from "@inf.codes/ui/agents/agent-code";
import * as approvalCard from "@inf.codes/ui/agents/approval-card";
import * as citations from "@inf.codes/ui/agents/citations";
import * as codeBlock from "@inf.codes/ui/agents/code-block";
import * as contextMeter from "@inf.codes/ui/agents/context-meter";
import * as fileDiff from "@inf.codes/ui/agents/file-diff";
import * as iconSwap from "@inf.codes/ui/agents/icon-swap";
import * as imageGeneration from "@inf.codes/ui/agents/image-generation";
import * as reasoningText from "@inf.codes/ui/agents/loading-states/reasoning-text";
import * as thinkingShimmer from "@inf.codes/ui/agents/loading-states/thinking-shimmer";
import * as message from "@inf.codes/ui/agents/message";
import * as promptActions from "@inf.codes/ui/agents/prompt-actions";
import * as streamingResponse from "@inf.codes/ui/agents/streaming-response";
import * as todos from "@inf.codes/ui/agents/todo-list";
import * as toolApproval from "@inf.codes/ui/agents/tool-approval";
import * as toolResult from "@inf.codes/ui/agents/tool-result";
import * as badge from "@inf.codes/ui/components/badge";
import * as button from "@inf.codes/ui/components/button";
import * as checkbox from "@inf.codes/ui/components/checkbox";
import * as codeEditor from "@inf.codes/ui/components/code-editor";
import * as contextMenu from "@inf.codes/ui/components/context-menu";
import * as dialog from "@inf.codes/ui/components/dialog";
import * as menu from "@inf.codes/ui/components/dropdown-menu";
import * as icons from "@inf.codes/ui/components/icons";
import * as input from "@inf.codes/ui/components/input";
import * as label from "@inf.codes/ui/components/label";
import * as mascot from "@inf.codes/ui/components/mascot";
import * as menuMotion from "@inf.codes/ui/components/menu-motion";
import * as nativeSelect from "@inf.codes/ui/components/native-select";
import * as popover from "@inf.codes/ui/components/popover";
import * as providerIcons from "@inf.codes/ui/components/provider-icons";
import * as select from "@inf.codes/ui/components/select";
import * as selection from "@inf.codes/ui/components/selection";
import * as sheet from "@inf.codes/ui/components/sheet";
import * as slider from "@inf.codes/ui/components/slider";
import * as statusDot from "@inf.codes/ui/components/status-dot";
import * as toggle from "@inf.codes/ui/components/switch";
import * as tabs from "@inf.codes/ui/components/tabs";
import * as textarea from "@inf.codes/ui/components/textarea";
import * as toast from "@inf.codes/ui/components/toast";
import * as tooltip from "@inf.codes/ui/components/tooltip";

// Trusted plugins share the host's component implementations and React context.
export const controls = {
  "@inf.codes/ui/agents/message": message,
  "@inf.codes/ui/agents/streaming-response": streamingResponse,
  "@inf.codes/ui/agents/icon-swap": iconSwap,
  "@inf.codes/ui/components/status-dot": statusDot,
  "@inf.codes/ui/agents/prompt-actions": promptActions,
  "@inf.codes/ui/agents/context-meter": contextMeter,
  "@inf.codes/ui/agents/approval-card": approvalCard,
  "@inf.codes/ui/agents/citations": citations,
  "@inf.codes/ui/agents/tool-approval": toolApproval,
  "@inf.codes/ui/components/icons": icons,
  "@inf.codes/ui/components/provider-icons": providerIcons,
  "@inf.codes/ui/components/selection": selection,
  "@inf.codes/ui/components/sheet": sheet,
  "@inf.codes/ui/components/popover": popover,
  "@inf.codes/ui/components/menu-motion": menuMotion,
  "@inf.codes/ui/components/slider": slider,
  "@inf.codes/ui/components/mascot": mascot,
  "@inf.codes/ui/agents/agent-code": agentCode,
  "@inf.codes/ui/agents/tool-result": toolResult,
  "@inf.codes/ui/agents/code-block": codeBlock,
  "@inf.codes/ui/agents/file-diff": fileDiff,
  "@inf.codes/ui/agents/todo-list": todos,
  "@inf.codes/ui/agents/agent-activity": agentActivity,
  "@inf.codes/ui/agents/loading-states/thinking-shimmer": thinkingShimmer,
  "@inf.codes/ui/agents/loading-states/reasoning-text": reasoningText,
  "@inf.codes/ui/agents/image-generation": imageGeneration,
  "@inf.codes/ui/components/button": button,
  "@inf.codes/ui/components/badge": badge,
  "@inf.codes/ui/components/checkbox": checkbox,
  "@inf.codes/ui/components/code-editor": codeEditor,
  "@inf.codes/ui/components/context-menu": contextMenu,
  "@inf.codes/ui/components/dialog": dialog,
  "@inf.codes/ui/components/dropdown-menu": menu,
  "@inf.codes/ui/components/input": input,
  "@inf.codes/ui/components/label": label,
  "@inf.codes/ui/components/native-select": nativeSelect,
  "@inf.codes/ui/components/textarea": textarea,
  "@inf.codes/ui/components/switch": toggle,
  "@inf.codes/ui/components/tabs": tabs,
  "@inf.codes/ui/components/select": select,
  "@inf.codes/ui/components/toast": toast,
  "@inf.codes/ui/components/tooltip": tooltip,
};
export const primitives = new Set<unknown>(
  Object.values(controls).flatMap((module) => Object.values(module)),
);
