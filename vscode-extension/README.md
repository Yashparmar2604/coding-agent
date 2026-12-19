# Patchloom AI Coding Agent

Bring an AI coding assistant into VS Code. Patchloom can inspect files in your
open workspace, propose edits for your review, and suggest terminal commands
that you approve before they run. It uses your Patchloom API service and
OpenRouter.

[Install Patchloom AI Coding Agent from the Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=yashparmar2604.cli-tool-vscode-agent)

## What Patchloom can do

- Chat about the code in your open workspace.
- Choose **Agent** mode to make changes with approval, or **Plan** mode for
  read-only exploration and an ordered implementation plan.
- List and read eligible workspace text files for context.
- Propose creating or replacing files; review the proposed content and approve
  each write in VS Code.
- Suggest terminal commands; review and approve each command before it runs.

File access is limited to the open workspace. Common sensitive paths such as
`.env*`, `.git`, `node_modules`, and private-key files are excluded. Approved
commands run from the selected workspace and have a 60-second timeout.

## Get started

1. Install the extension from the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=yashparmar2604.cli-tool-vscode-agent).
2. Open a workspace folder and select the **Patchloom** icon in the Activity
   Bar, then start a chat.

The extension connects directly to the shared Patchloom API hosted at
`https://coding-agent-1ydn.onrender.com`. The API service needs
`OPENROUTER_API_KEY` and `OPENROUTER_DEFAULT_MODEL` configured on the server.
Users do not need to configure an API URL or provide provider credentials.

## Privacy and usage

Prompts, files the agent reads, and approved command output are sent to the
configured Patchloom service and OpenRouter. Do not use the extension with
sensitive source code, credentials, or personal data unless you are comfortable
with that data flow.

The shared API endpoint is public and rate-limited by client IP, not protected
by individual user accounts. In-memory rate limits reset when the service
restarts. The service owner should configure an OpenRouter spending limit.

Agent-mode file writes and terminal commands require explicit approval in VS
Code. Plan mode only exposes read-only workspace tools and cannot write files or
run commands. Review each proposed change and command before approving it.

## Troubleshooting

If the chat view says **“There is no data provider registered that can provide
view data,”** update the extension to version 0.1.2 or newer and reload VS Code.
That message indicates the older Marketplace manifest did not declare the chat
view as a webview.

## Feedback and support

If Patchloom is useful to you, please leave an honest rating on the
[Marketplace listing](https://marketplace.visualstudio.com/items?itemName=yashparmar2604.cli-tool-vscode-agent#review-details).
For bug reports or feature requests, use the
[GitHub Issues page](https://github.com/Yashparmar2604/coding-agent/issues).
