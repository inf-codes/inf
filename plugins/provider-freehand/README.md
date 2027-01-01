# Freehand

Use [Microsoft Freehand](https://github.com/microsoft/FreeHand) in Inf.
The plugin starts the local `freehand acp` command in the selected workspace.

**Freehand runs shell commands without asking for approval.** It has your
account's access to files, credentials and the network, including files
outside the project. Only enable it for trusted work. Use an isolated machine
for untrusted projects.

## Connect and choose a model

1. [Install the CLI](https://github.com/microsoft/FreeHand#install) on the
   computer that hosts the workspace and run `freehand login` there. Inf
   detects standard installations on macOS and Linux.
2. On that computer, open **Settings → Providers → Freehand → Configure**.
   Click **Check connection**. For a custom installation, enter the path
   from `command -v freehand` without arguments and click **Connect & check**.
   Inf runs `freehand models` to list models for the active Freehand connection.
3. Open the model picker below the message field. Choose **Freehand** and a
   model, then confirm full access for this chat. If the list is empty,
   choose **Provider default** to use Freehand's configured model.

When you pick a specific model, you can also set **Reasoning effort**.
The CLI doesn't report which levels each model supports. If a model rejects
the selected level, try **Auto**.

You can set Freehand as the default provider in Settings. Use **Review access**
in each new chat before sending. The default alone grants no permissions.

Access applies only to this chat on this device. Click **Full access**
(**Full** on narrow screens) to restore your previous provider and model.
Switching providers, reconnecting the executable or reloading Inf clears
the grant for new messages. Stop active work or remove queued messages
separately.

## What stays in the chat

Each chat has its own Freehand session. Changing the model or reasoning
effort starts a new session in the same chat. Inf quotes up to 96,000 bytes
of recent text from completed Freehand exchanges. The quote excludes old
attachments, tool activity and messages from other providers. Your full
conversation stays in Inf.

Inf sends the current message, attachments, selected skills, plugin context
and any explicit fork history. It includes tool instructions only for selected
skills, including the delegate skill on assignments from Inf Control.

To resend a failed turn, choose **Retry in composer** and check the model
and access before sending. Automatic read-only retries cannot run Freehand.

## Other ways to run Freehand

- **GitHub** lets you select Freehand for an issue or pull request. Confirm
  full access for each launch. A read-only review is a request to the agent.
  The shell still has permission to write.
- **Inf Control** asks before delivering each message to Freehand. Review the
  target computer and assignment before granting access for that message.
- **Automations** can use a chat with a completed Freehand reply. At creation
  you grant full access for every run of that task. Pause or stop the task in
  Automations. Switching providers in the chat leaves the task unchanged.
