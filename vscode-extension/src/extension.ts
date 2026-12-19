import { exec } from "node:child_process";
import { promisify } from "node:util";
import { randomBytes } from "node:crypto";
import * as vscode from "vscode";

const execAsync = promisify(exec);
const API_BASE_URL = "https://coding-agent-1ydn.onrender.com";
const MAX_TURNS = 8;
const MAX_FILE_BYTES = 100_000;
const MAX_WRITE_CHARS = 40_000;

interface AgentToolCall {
    id: string;
    type: "function";
    function: {
        name: string;
        arguments: string;
    };
}

interface AgentMessage {
    role: "user" | "assistant" | "tool";
    content: string | null;
    tool_call_id?: string;
    tool_calls?: AgentToolCall[];
}

interface AgentTurn {
    content: string;
    toolCalls: AgentToolCall[];
}

type ToolArguments = Record<string, unknown>;
type AgentMode = "agent" | "plan";

class AgentViewProvider implements vscode.WebviewViewProvider {
    private view: vscode.WebviewView | undefined;
    private readonly messages: Record<AgentMode, AgentMessage[]> = {
        agent: [],
        plan: [],
    };
    private busy = false;

    resolveWebviewView(view: vscode.WebviewView): void {
        this.view = view;
        view.webview.options = { enableScripts: true };
        view.webview.html = this.getHtml(view.webview);
        view.webview.onDidReceiveMessage((message: unknown) => {
            if (!isRecord(message)) return;
            if (message.type === "clear" && !this.busy) {
                this.messages.agent.length = 0;
                this.messages.plan.length = 0;
                return;
            }
            if (message.type !== "userMessage" || typeof message.text !== "string" ||
                (message.mode !== "agent" && message.mode !== "plan"))
                return;
            void this.run(message.text, message.mode);
        });
    }

    private post(type: string, value: Record<string, unknown> = {}): void {
        void this.view?.webview.postMessage({ type, ...value });
    }

    private async run(prompt: string, mode: AgentMode): Promise<void> {
        const text = prompt.trim();
        if (!text || this.busy) return;
        const messages = this.messages[mode];
        const root = vscode.workspace.workspaceFolders?.[0]?.uri;
        if (!root) {
            this.post("error", { text: "Open a workspace folder before using the coding agent." });
            return;
        }
        if (messages.length >= 40) {
            this.post("error", { text: "This conversation reached its context limit. Clear the chat and start a new one." });
            return;
        }
        this.busy = true;
        this.post("busy", { value: true });
        messages.push({ role: "user", content: text });

        try {
            for (let turnIndex = 0; turnIndex < MAX_TURNS; turnIndex++) {
                this.post("status", { text: `Thinking (${turnIndex + 1}/${MAX_TURNS})...` });
                const turn = await this.requestTurn(messages, mode);
                if (turn.toolCalls.length === 0) {
                    if (turn.content.trim()) {
                        messages.push({ role: "assistant", content: turn.content });
                        this.post("assistant", { text: turn.content });
                    }
                    return;
                }

                messages.push({
                    role: "assistant",
                    content: turn.content || null,
                    tool_calls: turn.toolCalls,
                });
                if (turn.content.trim()) this.post("assistant", { text: turn.content });
                for (const call of turn.toolCalls) {
                    this.post("status", { text: `Using ${call.function.name}...` });
                    let result: string;
                    try {
                        result = await this.runTool(root, call, mode);
                    } catch (error) {
                        result = `Tool error: ${errorMessage(error)}`;
                    }
                    messages.push({
                        role: "tool",
                        tool_call_id: call.id,
                        content: result.slice(0, 12_000),
                    });
                    this.post("tool", {
                        name: call.function.name,
                        text: result.slice(0, 2_000),
                    });
                }
            }
            this.post("assistant", { text: "I stopped after the maximum number of agent steps. Review the changes, then continue with a new request." });
        } catch (error) {
            this.post("error", { text: errorMessage(error) });
        } finally {
            this.busy = false;
            this.post("busy", { value: false });
            this.post("status", { text: "" });
        }
    }

    private async requestTurn(messages: AgentMessage[], mode: AgentMode): Promise<AgentTurn> {
        let endpoint: URL;
        try {
            endpoint = new URL("/v1/agent/turn", API_BASE_URL);
        } catch {
            throw new Error("The Patchloom service URL is invalid.");
        }
        if (endpoint.protocol !== "https:" && endpoint.hostname !== "localhost" && endpoint.hostname !== "127.0.0.1")
            throw new Error("The agent service URL must use HTTPS.");

        const response = await fetch(endpoint, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ mode, messages }),
            signal: AbortSignal.timeout(90_000),
        });
        const payload: unknown = await response.json().catch(() => undefined);
        if (!response.ok) {
            const detail = isRecord(payload) && typeof payload.error === "string"
                ? `: ${payload.error}`
                : "";
            throw new Error(`The hosted agent returned HTTP ${response.status}${detail}`);
        }
        if (!isRecord(payload) || typeof payload.content !== "string" || !Array.isArray(payload.toolCalls))
            throw new Error("The hosted agent returned an invalid response.");

        const toolCalls: AgentToolCall[] = [];
        for (const value of payload.toolCalls) {
            if (!isRecord(value) || !isRecord(value.function) ||
                typeof value.id !== "string" || value.type !== "function" ||
                typeof value.function.name !== "string" ||
                typeof value.function.arguments !== "string") {
                throw new Error("The hosted agent returned an invalid tool call.");
            }
            toolCalls.push({
                id: value.id,
                type: "function",
                function: {
                    name: value.function.name,
                    arguments: value.function.arguments,
                },
            });
        }
        return { content: payload.content, toolCalls };
    }

    private async runTool(root: vscode.Uri, call: AgentToolCall, mode: AgentMode): Promise<string> {
        if (mode === "plan" && call.function.name !== "list_files" && call.function.name !== "read_file")
            throw new Error("Plan mode is read-only and cannot edit files or run commands.");
        let args: unknown;
        try {
            args = JSON.parse(call.function.arguments);
        } catch {
            throw new Error("The agent returned invalid tool arguments.");
        }
        if (!isRecord(args)) throw new Error("The agent returned invalid tool arguments.");

        switch (call.function.name) {
            case "list_files":
                return this.listFiles(root, args);
            case "read_file":
                return this.readFile(root, args);
            case "write_file":
                return this.writeFile(root, args);
            case "run_command":
                return this.runCommand(root, args);
            default:
                throw new Error(`Unsupported tool: ${call.function.name}`);
        }
    }

    private async listFiles(root: vscode.Uri, args: ToolArguments): Promise<string> {
        const target = this.targetUri(root, args.path, true);
        const entries: string[] = [];
        await this.walkDirectory(root, target.uri, target.relative, 0, entries);
        return entries.length ? entries.join("\n") : "No files found.";
    }

    private async walkDirectory(
        root: vscode.Uri,
        directory: vscode.Uri,
        relative: string,
        depth: number,
        entries: string[],
    ): Promise<void> {
        if (depth > 4 || entries.length >= 100) return;
        await this.assertNoSymlinks(root, relative ? relative.split("/") : []);
        const children = await vscode.workspace.fs.readDirectory(directory);
        for (const [name, type] of children) {
            if (isSensitiveSegment(name)) continue;
            const childPath = relative ? `${relative}/${name}` : name;
            const isDirectory = (type & vscode.FileType.Directory) !== 0;
            entries.push(`${isDirectory ? "[dir] " : ""}${childPath}`);
            if (isDirectory && depth < 4 && entries.length < 100) {
                await this.walkDirectory(root, vscode.Uri.joinPath(directory, name), childPath, depth + 1, entries);
            }
        }
    }

    private async readFile(root: vscode.Uri, args: ToolArguments): Promise<string> {
        const target = this.targetUri(root, args.path, false);
        await this.assertNoSymlinks(root, target.relative.split("/"));
        const stat = await vscode.workspace.fs.stat(target.uri);
        if ((stat.type & vscode.FileType.File) === 0)
            throw new Error("The requested path is not a file.");
        if (stat.size > MAX_FILE_BYTES)
            throw new Error("The requested file is too large to read.");
        const content = await vscode.workspace.fs.readFile(target.uri);
        if (content.includes(0)) throw new Error("Binary files cannot be sent to the hosted agent.");
        return new TextDecoder().decode(content);
    }

    private async writeFile(root: vscode.Uri, args: ToolArguments): Promise<string> {
        const target = this.targetUri(root, args.path, false);
        if (typeof args.content !== "string" || args.content.length > MAX_WRITE_CHARS)
            throw new Error(`File content must be text no longer than ${MAX_WRITE_CHARS} characters.`);
        await this.assertNoSymlinks(root, target.relative.split("/"));
        const openDocument = vscode.workspace.textDocuments.find(
            (document) => document.uri.toString() === target.uri.toString() && document.isDirty,
        );
        if (openDocument)
            throw new Error("Save or close the file's unsaved editor changes before asking the agent to replace it.");

        let exists = false;
        try {
            const stat = await vscode.workspace.fs.stat(target.uri);
            exists = (stat.type & vscode.FileType.File) !== 0;
            if (!exists) throw new Error("The target path exists but is not a file.");
        } catch (error) {
            if (!(error instanceof vscode.FileSystemError) || error.code !== "FileNotFound") throw error;
        }

        const proposed = await vscode.workspace.openTextDocument({
            language: languageForPath(target.relative),
            content: args.content,
        });
        if (exists) {
            await vscode.commands.executeCommand(
                "vscode.diff",
                target.uri,
                proposed.uri,
                `Proposed agent change: ${target.relative}`,
            );
        } else {
            await vscode.window.showTextDocument(proposed, { preview: true });
        }

        const approval = await vscode.window.showWarningMessage(
            `Allow the agent to ${exists ? "replace" : "create"} "${target.relative}"? Review the proposed content in the editor first.`,
            { modal: true },
            "Apply",
        );
        if (approval !== "Apply") return `The user declined the proposed write to ${target.relative}.`;

        const segments = target.relative.split("/");
        const parent = vscode.Uri.joinPath(root, ...segments.slice(0, -1));
        await vscode.workspace.fs.createDirectory(parent);
        await vscode.workspace.fs.writeFile(target.uri, new TextEncoder().encode(args.content));
        return `Wrote ${target.relative}.`;
    }

    private async runCommand(root: vscode.Uri, args: ToolArguments): Promise<string> {
        if (typeof args.command !== "string" || !args.command.trim() || args.command.length > 2_000)
            throw new Error("The proposed command is empty or too long.");
        if (root.scheme !== "file" || !root.fsPath)
            throw new Error("Shell commands are only supported for file-backed workspace folders.");
        const approval = await vscode.window.showWarningMessage(
            `The agent wants to run this command in the workspace. It may change files or have other side effects:\n\n${args.command}`,
            { modal: true },
            "Run",
        );
        if (approval !== "Run") return "The user declined to run the command.";

        try {
            const result = await execAsync(args.command, {
                cwd: root.fsPath,
                timeout: 60_000,
                maxBuffer: 512 * 1024,
                windowsHide: true,
            });
            return [result.stdout, result.stderr].filter(Boolean).join("\n").slice(0, 10_000) || "Command completed with no output.";
        } catch (error) {
            if (isRecord(error)) {
                const stdout = typeof error.stdout === "string" ? error.stdout : "";
                const stderr = typeof error.stderr === "string" ? error.stderr : "";
                return [
                    `Command failed: ${errorMessage(error)}`,
                    stdout,
                    stderr,
                ].filter(Boolean).join("\n").slice(0, 10_000);
            }
            throw error;
        }
    }

    private targetUri(
        root: vscode.Uri,
        rawPath: unknown,
        allowRoot: boolean,
    ): { uri: vscode.Uri; relative: string } {
        if (typeof rawPath !== "string" || rawPath.length > 500)
            throw new Error("A valid relative workspace path is required.");
        const normalized = rawPath.replace(/\\/g, "/");
        if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized))
            throw new Error("Absolute paths are not allowed.");
        const segments = normalized.split("/").filter((segment) => segment && segment !== ".");
        if (segments.some((segment) => segment === ".." || isSensitiveSegment(segment)))
            throw new Error("The requested path is outside the allowed workspace files.");
        if (!allowRoot && segments.length === 0)
            throw new Error("A file path is required.");
        const relative = segments.join("/");
        return {
            uri: segments.length ? vscode.Uri.joinPath(root, ...segments) : root,
            relative,
        };
    }

    private async assertNoSymlinks(root: vscode.Uri, segments: string[]): Promise<void> {
        let current = root;
        for (const segment of segments) {
            current = vscode.Uri.joinPath(current, segment);
            let stat: vscode.FileStat;
            try {
                stat = await vscode.workspace.fs.stat(current);
            } catch (error) {
                if (error instanceof vscode.FileSystemError && error.code === "FileNotFound") return;
                throw error;
            }
            if ((stat.type & vscode.FileType.SymbolicLink) !== 0)
                throw new Error("Access through symbolic links is not allowed.");
        }
    }

    private getHtml(webview: vscode.Webview): string {
        const nonce = randomBytes(16).toString("base64");
        return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
  <title>Patchloom AI Coding Agent</title>
  <style>
    :root {
      color-scheme: var(--vscode-color-scheme);
      --surface: var(--vscode-sideBar-background);
      --border: var(--vscode-panel-border);
      --accent: var(--vscode-button-background);
      --accent-foreground: var(--vscode-button-foreground);
      --muted: var(--vscode-descriptionForeground);
    }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 0 0 12px; color: var(--vscode-foreground); background: var(--surface); font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); }
    button, textarea { font: inherit; color: inherit; }
    .topbar { position: sticky; top: 0; z-index: 1; padding: 12px 12px 10px; background: var(--surface); border-bottom: 1px solid var(--border); }
    .brand { display: flex; align-items: center; gap: 9px; }
    .brand-mark { display: grid; width: 28px; height: 28px; place-items: center; border-radius: 8px; color: var(--accent-foreground); background: var(--accent); font-size: 14px; font-weight: 700; }
    .brand-name { font-size: 13px; font-weight: 650; letter-spacing: .01em; }
    .brand-caption { margin-top: 2px; color: var(--muted); font-size: 11px; }
    .mode-switch { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; margin-top: 12px; padding: 3px; border: 1px solid var(--border); border-radius: 9px; background: var(--vscode-input-background); }
    .mode-button { min-height: 31px; border: 0; border-radius: 6px; background: transparent; color: var(--muted); cursor: pointer; font-size: 12px; font-weight: 600; }
    .mode-button[aria-pressed="true"] { color: var(--vscode-foreground); background: var(--vscode-editor-background); box-shadow: 0 1px 3px #0003; }
    .mode-button:disabled { cursor: default; opacity: .65; }
    .mode-description { margin: 7px 2px 0; color: var(--muted); font-size: 11px; line-height: 1.4; }
    #conversation { padding: 16px 12px 8px; }
    #welcome { padding: 10px 4px 16px; }
    #welcome h2 { margin: 0 0 7px; font-size: 17px; font-weight: 650; }
    #welcome p { margin: 0; color: var(--muted); font-size: 12px; line-height: 1.55; }
    .starter { margin-top: 12px; padding: 8px 10px; border: 1px solid var(--border); border-radius: 8px; background: transparent; text-align: left; cursor: pointer; font-size: 11px; }
    .starter:hover, .clear-button:hover { background: var(--vscode-toolbar-hoverBackground); }
    #messages { display: flex; flex-direction: column; gap: 12px; }
    .message { min-width: 0; }
    .message.user { margin-left: 12px; padding: 9px 10px; border: 1px solid var(--border); border-radius: 10px 10px 3px 10px; background: var(--vscode-input-background); }
    .message.assistant { padding: 1px 2px 6px; }
    .message.tool { padding: 8px 9px; border-left: 2px solid var(--vscode-textLink-foreground); background: var(--vscode-textCodeBlock-background); }
    .message.error { padding: 8px 9px; border-left: 2px solid var(--vscode-errorForeground); }
    .label { margin-bottom: 5px; color: var(--muted); font-size: 10px; font-weight: 650; letter-spacing: .04em; text-transform: uppercase; }
    .body { white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.55; font-size: 12px; }
    #status { min-height: 15px; margin: 0; padding: 0 12px 8px; color: var(--muted); font-size: 11px; }
    .composer { margin: 0 10px; padding: 8px; border: 1px solid var(--vscode-input-border, var(--border)); border-radius: 10px; background: var(--vscode-input-background); }
    .composer:focus-within { border-color: var(--vscode-focusBorder); }
    textarea { display: block; width: 100%; min-height: 66px; max-height: 180px; padding: 2px 2px 7px; resize: vertical; border: 0; outline: 0; background: transparent; font-size: 12px; line-height: 1.5; }
    textarea::placeholder { color: var(--muted); }
    .composer-actions { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .hint { color: var(--muted); font-size: 10px; }
    .send-button { min-width: 61px; min-height: 28px; padding: 4px 10px; border: 0; border-radius: 6px; color: var(--accent-foreground); background: var(--accent); cursor: pointer; font-size: 11px; font-weight: 650; }
    .send-button:disabled { opacity: .55; cursor: default; }
    .bottom-actions { display: flex; justify-content: flex-end; padding: 5px 10px 0; }
    .clear-button { padding: 4px 7px; border: 0; border-radius: 5px; background: transparent; color: var(--muted); cursor: pointer; font-size: 10px; }
  </style>
</head>
<body>
  <header class="topbar">
    <div class="brand">
      <div class="brand-mark" aria-hidden="true">P</div>
      <div><div class="brand-name">Patchloom</div><div class="brand-caption">AI coding workspace</div></div>
    </div>
    <div class="mode-switch" role="group" aria-label="Assistant mode">
      <button class="mode-button" id="agentMode" type="button" aria-pressed="true">✦ Agent</button>
      <button class="mode-button" id="planMode" type="button" aria-pressed="false">≡ Plan</button>
    </div>
    <p class="mode-description" id="modeDescription">Make changes with approval before files are written or commands run.</p>
  </header>
  <main id="conversation">
    <section id="welcome">
      <h2>What are we building?</h2>
      <p>Ask about your open workspace. Choose Plan to map out an approach first, or Agent to work on changes.</p>
      <button class="starter" id="starter" type="button">✦ &nbsp; Explore this project and suggest improvements</button>
    </section>
  <div id="messages" role="log" aria-live="polite"></div>
  </main>
  <p id="status"></p>
  <form class="composer" id="composer">
    <textarea id="prompt" aria-label="Message" placeholder="Ask Patchloom anything..." rows="3"></textarea>
    <div class="composer-actions">
      <span class="hint">Enter to send · Shift+Enter for a new line</span>
      <button class="send-button" id="send" type="submit">Send ↑</button>
    </div>
  </form>
  <div class="bottom-actions"><button class="clear-button" id="clear" type="button">Clear conversation</button></div>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const messages = document.getElementById('messages');
    const prompt = document.getElementById('prompt');
    const send = document.getElementById('send');
    const status = document.getElementById('status');
    const clear = document.getElementById('clear');
    const welcome = document.getElementById('welcome');
    const modeDescription = document.getElementById('modeDescription');
    const modeButtons = [document.getElementById('agentMode'), document.getElementById('planMode')];
    let mode = 'agent';
    function selectMode(nextMode) {
      mode = nextMode;
      modeButtons[0].setAttribute('aria-pressed', String(mode === 'agent'));
      modeButtons[1].setAttribute('aria-pressed', String(mode === 'plan'));
      modeDescription.textContent = mode === 'plan'
        ? 'Read-only exploration and a clear implementation plan. No files are changed.'
        : 'Make changes with approval before files are written or commands run.';
    }
    modeButtons[0].addEventListener('click', () => selectMode('agent'));
    modeButtons[1].addEventListener('click', () => selectMode('plan'));
    function addMessage(label, text, kind) {
      welcome.hidden = true;
      const card = document.createElement('section');
      card.className = 'message ' + kind;
      const heading = document.createElement('div');
      heading.className = 'label';
      heading.textContent = label;
      const body = document.createElement('div');
      body.className = 'body';
      body.textContent = text;
      card.append(heading, body);
      messages.append(card);
      card.scrollIntoView({ block: 'nearest' });
    }
    function submit() {
      const text = prompt.value.trim();
      if (!text || send.disabled) return;
      addMessage('You', text, 'user');
      prompt.value = '';
      prompt.style.height = '';
      vscode.postMessage({ type: 'userMessage', text, mode });
    }
    document.getElementById('composer').addEventListener('submit', event => {
      event.preventDefault();
      submit();
    });
    prompt.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        submit();
      }
    });
    prompt.addEventListener('input', () => {
      prompt.style.height = 'auto';
      prompt.style.height = Math.min(prompt.scrollHeight, 180) + 'px';
    });
    document.getElementById('starter').addEventListener('click', () => {
      prompt.value = 'Explore this project and suggest improvements.';
      prompt.focus();
    });
    clear.addEventListener('click', () => {
      messages.replaceChildren();
      welcome.hidden = false;
      vscode.postMessage({ type: 'clear' });
    });
    window.addEventListener('message', event => {
      const message = event.data;
      if (message.type === 'assistant') addMessage(mode === 'plan' ? 'Plan' : 'Patchloom', message.text, 'assistant');
      if (message.type === 'error') addMessage('Error', message.text, 'error');
      if (message.type === 'tool') addMessage('Workspace · ' + message.name, message.text, 'tool');
      if (message.type === 'status') status.textContent = message.text;
      if (message.type === 'busy') {
        send.disabled = message.value;
        clear.disabled = message.value;
        modeButtons.forEach(button => button.disabled = message.value);
      }
    });
  </script>
</body>
</html>`;
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}

function isSensitiveSegment(segment: string): boolean {
    const value = segment.toLowerCase();
    return value === ".git" ||
        value === "node_modules" ||
        value === ".venv" ||
        value === ".ssh" ||
        value === "id_rsa" ||
        value === "id_ed25519" ||
        value === ".env" ||
        value.startsWith(".env.") ||
        value.endsWith(".pem") ||
        value.endsWith(".key");
}

function languageForPath(path: string): string {
    const extension = path.split(".").pop()?.toLowerCase();
    const language: Record<string, string> = {
        ts: "typescript",
        tsx: "typescriptreact",
        js: "javascript",
        jsx: "javascriptreact",
        json: "json",
        md: "markdown",
        py: "python",
        css: "css",
        html: "html",
    };
    return extension ? language[extension] ?? "plaintext" : "plaintext";
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export function activate(context: vscode.ExtensionContext): void {
    const provider = new AgentViewProvider();
    context.subscriptions.push(
        vscode.window.registerWebviewViewProvider("cliTool.agentView", provider),
        vscode.commands.registerCommand("cliTool.openChat", () =>
            vscode.commands.executeCommand("workbench.view.extension.cliTool")),
    );
}

export function deactivate(): void {}
