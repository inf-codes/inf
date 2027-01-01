import {
  type ChatSelectionActions,
  chatSelectionSlot,
  defineView,
} from "@inf.codes/ui-runtime";

export default defineView((ui) => {
  ui.slots.add<ChatSelectionActions>(
    chatSelectionSlot,
    ({ quotation, canCompose, insertText }) => {
      const draft = `Explain the passage.\n\n${quotation}`;
      if (!canCompose || !quotation || draft.length > 8192) return null;
      return (
        <button type="button" onClick={() => insertText(draft)}>
          Explain
        </button>
      );
    },
  );
});
