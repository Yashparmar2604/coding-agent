# AI CLI Agent

A Bun-based AI coding assistant with Agent, Plan, and Ask modes. File changes and
shell commands are staged for explicit approval before application.

## Requirements

- Bun 1.3 or later
- Node.js 24 for the included Node test runner
- An OpenRouter API key and a model identifier
- Git for repository status and diff commands

## Install and configure

```powershell
bun install
Copy-Item .env.example .env
```

Set `OPENROUTER_API_KEY` and `OPENROUTER_DEFAULT_MODEL` in `.env`, or set them
in your process environment. Keep real credentials out of version control.
`FIRECRAWL_API_KEY` is optional and enables web research.

Run the configuration check and launch the interactive CLI:

```powershell
bun run index.ts doctor
bun run index.ts wakeup
```

## Commands

```text
cli-agent [--workspace <path>] [--json] wakeup
cli-agent [--workspace <path>] [--json] agent [--prompt <task>] [--yes]
cli-agent agent --prompt <task> --save-session
cli-agent history
cli-agent resume <session-id> --prompt <follow-up>
cli-agent history --clear
cli-agent [--workspace <path>] [--json] doctor
cli-agent [--workspace <path>] [--json] status
cli-agent [--workspace <path>] [--json] diff
cli-agent [--workspace <path>] undo
cli-agent --workspace <path> whatsapp serve
cli-agent whatsapp inbox
cli-agent --workspace <path> whatsapp process <message-id>
cli-agent whatsapp reply <message-id>
cli-agent --workspace <path> telegram run
cli-agent ask <prompt>
cli-agent api serve
```

`--prompt` skips the task-entry prompt. `--yes` explicitly approves all staged
mutations and is intended for automation. With `--json`, approvals are not
prompted: staged changes are discarded unless `--yes` is also provided. Status
and diff require the selected workspace to be a Git repository.
`undo` restores the latest approved file changes if they have not changed since.
Session history is opt-in and saved locally under `~/.cli-tool/sessions.json`;
it includes prompts and final responses. Resume provides that saved text as
context but does not restore prior tool state. Undo snapshots are stored locally
under `~/.cli-tool/backups` and may contain changed file contents.
Use `history --clear` to remove saved prompts and responses.

## Shared public answer service

The hosted answer API and Telegram bot share the OpenRouter key configured on
the server. The API returns text and code only; it cannot access or change local
files or run shell commands. Public requests are limited to 3 per client per
minute and 10 total requests per minute. Limits are in-memory for one service
instance and reset when it restarts. Free model availability and provider
quotas are not guaranteed. Prompts are sent to OpenRouter; do not send
sensitive information.

### Deploy on Render

1. Put the source in a GitHub repository. Do not commit `.env`; `.dockerignore`
   excludes environment files from the Docker image.
2. In Render, create a **Web Service** from that repository and select Docker.
   The included `Dockerfile` installs Bun dependencies and starts
   `bun run index.ts api serve`. Set the health-check path to `/health` and
   keep the service to one instance so only one process polls Telegram.
3. Add these environment variables in Render's service settings:
   - `OPENROUTER_API_KEY`
   - `OPENROUTER_DEFAULT_MODEL`
   - `TELEGRAM_BOT_TOKEN`
   - `TELEGRAM_ALLOWED_USER_IDS` (comma-separated numeric user IDs; use `*` only if you intend the bot to be public)
4. Deploy. The Render service URL is the hosted API base URL. Keep the
   OpenRouter key and Telegram token in Render's environment settings, never
   in the executable or a public repository.

Render's free web services spin down when idle, so they cannot keep Telegram
polling continuously. Use an always-on paid Web Service for the bot. Running a
second polling process locally at the same time can conflict with the hosted
poller.

### Use from a terminal or Telegram

Set `PATCHLOOM_API_URL` to the Render URL on a user's computer. The hosted
terminal command needs no OpenRouter key:

```powershell
$env:PATCHLOOM_API_URL = "https://<your-render-service>.onrender.com"
bun run index.ts ask "Generate a simple HTML landing page"
```

Or, after downloading the standalone CLI, run `cli-agent ask "..."` with that
environment variable set. Existing `agent` commands still run locally and
require the user's own OpenRouter key; they do not send local workspace access
to the hosted API.

The Telegram bot uses long polling in the same Render service. Open the bot in
Telegram, press **Start**, and send a prompt. It shows a typing indicator and
streams longer replies in chunks. No inbox or workspace file edits are used.

### Patchloom AI Coding Agent extension

Patchloom adds an AI coding-agent chat view to VS Code and uses the same Render
service for model requests. It can list and read workspace files, propose file
writes, and propose shell commands. Each write and command requires an approval
prompt in VS Code; the extension restricts file tools to the open workspace
and skips common secret paths such as `.env*`, `.git`, and `node_modules`.

Prompts, files the agent reads, and approved command output are sent through the
Render service to OpenRouter. Do not use it with sensitive code unless you are
comfortable with that data flow. The agent endpoint is public and rate-limited by client IP
(12 requests/minute per IP, 60 total/minute, and at most 8 model turns per
task). These in-memory limits reset on service restart and are not user
accounts. Set a spending limit in OpenRouter before enabling public use.

The extension connects directly to the shared Render API at
`https://coding-agent-1ydn.onrender.com`. Users do not need to set an API URL
or provide an OpenRouter key.

After deploying the service, build the extension from the repository:

```powershell
cd vscode-extension
npm install
npm run package
```

Install **[Patchloom AI Coding Agent from the Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=yashparmar2604.cli-tool-vscode-agent)**,
or select **...** > **Install from VSIX...** and choose the generated
`cli-tool-vscode-agent-0.1.3.vsix` file. Open a workspace folder, then select
the **Patchloom** activity-bar icon.

The Marketplace extension ID is `yashparmar2604.cli-tool-vscode-agent`. If
Patchloom is useful, leave an honest rating on the Marketplace listing; report
bugs or request features through the repository's
[GitHub Issues](https://github.com/Yashparmar2604/coding-agent/issues).

## WhatsApp Cloud API

The WhatsApp integration accepts plain-text messages from explicitly allowlisted
senders, stores them in a local inbox, and never starts coding work directly
from the webhook. Processing requires local confirmation; file changes still
go through the normal approval prompt, and shell execution is disabled for
WhatsApp-originated tasks. When you process a request, its message text is sent
to the configured AI provider; do not send sensitive information.

1. Create a Meta app with the WhatsApp product and configure a WhatsApp Cloud
   API phone number.
2. In your local `.env`, set `WHATSAPP_ACCESS_TOKEN`,
   `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_APP_SECRET`, and a private
   `WHATSAPP_VERIFY_TOKEN`. Set `WHATSAPP_ALLOWED_FROM` to your own number in
   international format (country code and digits), without spaces; separate
   multiple senders with commas. Do not share or commit these values.
3. Start the local listener from the workspace:

   ```powershell
   bun run index.ts --workspace "D:\cli-tool" whatsapp serve
   ```

   The listener binds only to `127.0.0.1:8787` by default. Meta needs an HTTPS
   webhook URL, so expose this local endpoint using a trusted HTTPS tunnel or
   reverse proxy. In the Meta app, set the callback URL to
   `https://<your-public-host>/webhook`, use the same verify token, and
   subscribe the WhatsApp webhook to `messages`. Keep the listener and tunnel
   running while receiving messages.
4. Review queued tasks and process one from a terminal:

   ```powershell
   bun run index.ts whatsapp inbox
   bun run index.ts --workspace "D:\cli-tool" whatsapp process <message-id>
   ```

   Inspect and approve or reject any proposed file changes locally. A response
   is sent only to that allowlisted sender. If sending fails, the response is
   kept locally for retry:

   ```powershell
   bun run index.ts whatsapp reply <message-id>
   ```

Only signed Meta webhook requests are accepted. Non-text messages and
non-allowlisted senders are ignored. The inbox is stored locally at
`~/.cli-tool/whatsapp-inbox.json`; it is not exposed as a network API. Meta's
messaging policies and conversation-window rules apply to outbound replies.

## Tests and build

```powershell
bun run lint
bun run typecheck
bun run test
bun run build
```

The lint check currently uses TypeScript's unused-symbol checks; no separate
formatter or style linter is configured.

The build produces a platform-specific standalone executable in `dist`. CI
checks the typecheck/tests, and tagged GitHub releases publish compiled
executables for Windows, macOS, and Linux.

## Safety and workspace boundaries

File changes are reviewed before being written. Shell commands are also
approval-gated, run from the selected workspace, and have a 60-second timeout;
an approved arbitrary shell command can still make irreversible changes.
Review commands and output before approving them. The agent's default file
exclusions include `.env*`, `node_modules`, and `.git`.
