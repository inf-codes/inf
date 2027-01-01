# Freehand

Use [Microsoft Freehand](https://github.com/microsoft/FreeHand) in Inf.
The plugin starts the local `freehand acp` command in the selected workspace.

**Freehand runs shell commands without asking for approval.** It has your
account's access to files, credentials and the network, including files
outside the project. Only enable it for trusted work. Use an isolated machine
for untrusted projects.

## Connect

1. [Install the CLI](https://github.com/microsoft/FreeHand#install) on the
   computer that hosts the workspace. Run `freehand login` there and select
   the model in Freehand.
2. On that computer, open **Settings → Providers → Freehand → Configure**.
   Check the executable path and click **Connect**. On macOS or Linux,
   `command -v freehand` prints the path. Enter the executable path alone.
3. In the chat composer, select the hand icon and confirm **Enable Freehand**.
   Turn it off to return to your previous provider and model.

## What stays in the chat

- Each chat has its own Freehand session. Turning the mode back on resumes
  that session. An ordinary provider and Freehand keep separate histories
  even though both replies appear in the same Inf timeline.
- The switch applies to new messages in this chat on this client. Reloading
  Inf clears the switch. Requests already sent or queued keep their original
  permissions. Stop active work or remove queued messages separately.
- [Freehand's ACP interface](https://github.com/microsoft/FreeHand/blob/main/docs/acp.md)
  uses its own model settings. Inf sends the message, attachments, selected
  skills, plugin context and any explicit fork history. Inf only includes
  tool instructions for selected skills, including the delegate skill on
  assignments from Inf Control.
- Freehand needs full access. To resend a failed turn, use **Retry in composer**
  and check the mode before sending. Automatic read-only retries cannot run it.

## Other ways to run Freehand

- **GitHub** lets you select Freehand for an issue or pull request. Confirm
  full access for each launch. A read-only review is a request to the agent.
  The shell still has permission to write.
- **Inf Control** asks before delivering each message to Freehand. Review the
  target computer and assignment before granting access for that message.
- **Automations** can use a chat with a completed Freehand reply. At creation
  you grant full access for every run of that task. Pause or stop the task in
  Automations. Turning off the chat switch leaves the task unchanged.
