# Patchloom AI Coding Agent

A workspace-aware AI coding agent for VS Code, powered by your Render service
and OpenRouter.

## Setup

1. Deploy the project from
   [Yashparmar2604/coding-agent](https://github.com/Yashparmar2604/coding-agent)
   to Render as a Docker Web Service.
2. Set `OPENROUTER_API_KEY` and `OPENROUTER_DEFAULT_MODEL` in the Render
   service's environment settings.
3. In VS Code Settings, set **Patchloom AI Coding Agent: Api Url** to the Render service
   URL, such as `https://your-service.onrender.com`.
4. Open a workspace folder and select the **Patchloom** activity-bar icon.

After the Marketplace update is published, search for **Patchloom AI Coding
Agent** or install it by ID: `yashparmar2604.cli-tool-vscode-agent`.

## What it can do

- List and read text files in the open workspace.
- Propose creating or replacing a file. Review the proposed content and approve
  the write in VS Code before it is applied.
- Propose a shell command. Review and approve it before it runs in the workspace.

File access is limited to the open workspace. Common sensitive paths such as
`.env*`, `.git`, `node_modules`, and private-key files are excluded. Shell
commands are limited to file-backed workspaces and have a 60-second timeout.

## Privacy and usage

Prompts, files the agent reads, and approved command output are sent to the
configured Render service and OpenRouter. Do not send sensitive source code,
credentials, or personal data.

The shared agent endpoint is public and rate-limited by client IP, not protected
by individual user accounts. The in-memory limits reset when the service
restarts. The service owner should configure an OpenRouter spending limit.

The extension does not execute file writes or shell commands without explicit
approval in VS Code.
