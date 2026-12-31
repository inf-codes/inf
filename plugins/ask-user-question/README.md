# Ask User Question

Enable **Ask User Question** in **Plugins** on the computer running your chat. Try asking an agent to compare two layouts and let you choose one before it starts editing. In a Codex chat, try “Use Ask User Question to ask me whether to export as SVG or PNG.” The form appears in the chat and waits for your response.

## Answer in chat

On desktop or a paired phone, choose an option to see its preview. Questions marked **Select all that apply** accept several choices. You can type an **Other response** on any question. On a single-choice question, typing replaces your selection. On a multiple-choice question, your text can accompany the selected options.

Use **Next question** and **Previous question** to review your choices. **Submit response** sends all answers together and adds a summary to the conversation. **Stop turn** cancels the turn. Keep secrets out of answers.

## Agent tool

The optional plugin `inf.ask-user-question` registers `inf_ask_user_question`. It accepts one to ten unique questions with two to four distinct choices each. The server validates the nested objects before opening the form. For example, a call can include both a preview and a multiple-choice question.

```json
{
  "questions": [
    {
      "header": "Layout",
      "question": "How should projects appear?",
      "options": [
        {
          "label": "List",
          "description": "Show each project's status beside its name.",
          "preview": "Atlas    Active\nHarbor   Paused"
        },
        {
          "label": "Grid",
          "description": "Fit two project cards in each row.",
          "preview": "[ Atlas ]  [ Harbor ]"
        }
      ]
    },
    {
      "header": "Details",
      "question": "Which details should each project show?",
      "multiSelect": true,
      "options": [
        { "label": "Owner", "description": "Show the project lead." },
        { "label": "Activity", "description": "Show the last update." }
      ]
    }
  ]
}
```

The result includes the normalized `questions` and an `answers` object keyed by prompt. Selected previews and notes alongside choices appear in `annotations`. A single custom answer also appears in `response`.

## How Inf handles the request

- The only permission is `turn.ask`. Core binds the request to the active provider turn. The tool uses `ctx.turn.askForm` and the [shared Chat View form](../chat-view/questions.tsx) with React, Tailwind and the `@inf.codes/ui` approval card.
- Core hides this fallback from providers that declare `nativeQuestions`. Codex offers the plugin in ordinary chats and also accepts native question requests. A direct tool call returns the result to the caller. The ACP adapter can continue once in the same session with the submitted answers. A one-shot text provider can only display the summary.
- Core controls the timeout, up to four minutes or the remaining provider budget, whichever is shorter. Expiry and cancellation return no answers. The plugin never starts another turn or retries the request.
- Single-choice previews are plain text up to 4,096 UTF-16 code units. The serialized questions must fit in 32 KiB. Each option label and custom answer can use up to 4,096 UTF-8 bytes. Inf treats text matching a listed label as that choice.

Adapted from [BB Ask User Question](https://github.com/get-bb/bb/tree/ac5d625/plugins/ask-user-question).

## Verify

Run `bun test ./plugins/ask-user-question/tests` and `bun run --cwd plugins/ask-user-question typecheck` from the repository root. Tests use synthetic provider frames and render the shared question form with local and paired client snapshots. They require no account or running server.
