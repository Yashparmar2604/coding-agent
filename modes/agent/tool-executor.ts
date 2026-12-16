import fs from 'fs'
import path from 'path'
import { homedir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { applyPatch } from 'diff'
import { createHash } from 'node:crypto'
import type { AgentConfig, ActionLog } from './types.ts'
import type { ActionTracker } from './action-tracker.ts'

const TEXT_EXT = new Set([
    ".ts",
    ".tsx",
    ".js",
    ".jsx",
    ".mjs",
    ".cjs",
    ".json",
    ".md",
    ".mdx",
    ".css",
    ".html",
    ".yml",
    ".yaml",
    ".toml",
    ".txt",
]);

function isProbablyTextFile(filePath: string): boolean {
    const ext = path.extname(filePath).toLowerCase();
    return TEXT_EXT.has(ext) || ext === "";
}

export class ToolExecutor {
    private overlay = new Map<string, string>();
    private deleted = new Set<string>();
    private readonly tracker: ActionTracker;
    private readonly config: AgentConfig;
    private readonly norm = (rel: string) =>
        path.posix.normalize(rel.split(path.sep).join("/")).replace(/^\.\//, "");

    constructor(tracker: ActionTracker, config: AgentConfig) {
        this.tracker = tracker;
        this.config = config;
    }

    private undoJournalPath(): string {
        const workspace = path.resolve(this.config.codebasePath);
        const id = createHash("sha256").update(workspace).digest("hex");
        return path.join(homedir(), ".cli-tool", "backups", `${id}.json`);
    }

    private resolveSafe(rel: string): string {
        const abs = path.resolve(this.config.codebasePath, rel);
        const root = fs.realpathSync(path.resolve(this.config.codebasePath));
        let existing = abs;
        while (!fs.existsSync(existing)) {
            const parent = path.dirname(existing);
            if (parent === existing) throw new Error(`Invalid path: ${rel}`);
            existing = parent;
        }
        const realExisting = fs.realpathSync(existing);
        const relCheck = path.relative(root, realExisting);
        if (relCheck === ".." || relCheck.startsWith(`..${path.sep}`) || path.isAbsolute(relCheck)) {
            throw new Error(`Path escapes workspace: ${rel}`);
        }
        return abs;
    }

    private excluded(relPath: string): boolean {
        const norm = this.norm(relPath);
        const segments = norm.split("/");
        const base = segments[segments.length - 1] ?? "";

        for (const pat of this.config.excludePatterns) {
            if (pat === "*.log" && base.endsWith(".log")) return true;
            if (pat === ".env*" && base.startsWith(".env")) return true;
            if (pat.includes("*")) continue;
            if (segments.includes(pat) || norm === pat || norm.startsWith(`${pat}/`))
                return true;
        }
        return false;
    }

    private assertNotExcluded(rel: string, op: string): void {
        if (this.excluded(rel)) {
            throw new Error(`${op}: path is excluded by policy: ${rel}`);
        }
    }

    getEffectiveText(rel: string): string | undefined {
        const key = this.norm(rel);
        if (this.deleted.has(key)) return undefined;
        if (this.overlay.has(key)) return this.overlay.get(key);
        const abs = this.resolveSafe(rel);
        if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return undefined;
        return fs.readFileSync(abs, "utf8");
    }

    readFile(rel: string): string {
        this.assertNotExcluded(rel, "read_file");
        const abs = this.resolveSafe(rel);
        if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
            throw new Error(`File not found: ${rel}`);
        }
        const st = fs.statSync(abs);
        if (st.size > this.config.maxFileSizeToRead) {
            throw new Error(`File too large: ${rel}`);
        }
        const text = fs.readFileSync(abs, "utf8");
        this.tracker.log({
            type: "code_analysis",
            path: this.norm(rel),
            details: { after: text, toolName: "read_file" },
            status: "executed",
        });
        return text;
    }

    createFile(rel: string, content: string): string {
        if (!this.config.tools.allowFileCreation)
            throw new Error("File creation disabled");
        this.assertNotExcluded(rel, "create_file");
        const key = this.norm(rel);
        const abs = this.resolveSafe(rel);
        if (fs.existsSync(abs) && !this.deleted.has(key)) {
            throw new Error(`create_file: already exists: ${rel}`);
        }
        this.deleted.delete(key);
        this.overlay.set(key, content);
        this.tracker.log({
            type: "file_create",
            path: key,
            details: { after: content },
            status: "pending",
        });
        return `Staged new file: ${key}`;
    }

    modifyFile(rel: string, content: string): string {
        if (!this.config.tools.allowFileModification)
            throw new Error("File modification disabled");
        this.assertNotExcluded(rel, "modify_file");
        const before = this.getEffectiveText(rel);
        if (before === undefined)
            throw new Error(`modify_file: file not found: ${rel}`);
        const key = this.norm(rel);
        this.overlay.set(key, content);
        this.tracker.log({
            type: "file_modify",
            path: key,
            details: { before, after: content },
            status: "pending",
        });
        return `Staged update: ${key}`;
    }

    applyFilePatch(rel: string, patch: string): string {
        if (!this.config.tools.allowFileModification)
            throw new Error("File modification disabled");
        this.assertNotExcluded(rel, "apply_patch");
        const before = this.getEffectiveText(rel);
        if (before === undefined) throw new Error(`apply_patch: file not found: ${rel}`);
        const after = applyPatch(before, patch);
        if (after === false) throw new Error(`apply_patch: patch did not apply cleanly: ${rel}`);
        return this.modifyFile(rel, after);
    }

    deleteFile(rel: string): string {
        if (!this.config.tools.allowFileModification)
            throw new Error("File deletion disabled");
        this.assertNotExcluded(rel, "delete_file");
        const before = this.getEffectiveText(rel);
        if (before === undefined)
            throw new Error(`delete_file: file not found: ${rel}`);
        const key = this.norm(rel);
        this.overlay.delete(key);
        this.deleted.add(key);
        this.tracker.log({
            type: "file_delete",
            path: key,
            details: { before },
            status: "pending",
        });
        return `Staged delete: ${key}`;
    }

    createFolder(rel: string): string {
        if (!this.config.tools.allowFolderCreation)
            throw new Error("Folder creation disabled");
        this.assertNotExcluded(rel, "create_folder");
        const key = this.norm(rel);
        this.tracker.log({
            type: "folder_create",
            path: key,
            details: { after: key },
            status: "pending",
        });
        return `Staged folder: ${key}`;
    }

    listFiles(rel: string, recursive: boolean): string {
        this.assertNotExcluded(rel, "list_files");
        const abs = this.resolveSafe(rel);
        if (!fs.existsSync(abs)) throw new Error(`list_files: not found: ${rel}`);

        const lines: string[] = [];
        const walk = (dir: string, prefix: string) => {
            const entries = fs.readdirSync(dir, { withFileTypes: true });
            for (const ent of entries) {
                const full = path.join(dir, ent.name);
                const relP = path.relative(this.config.codebasePath, full);
                if (this.excluded(relP)) continue;
                if (ent.isDirectory()) {
                    lines.push(`${prefix}${ent.name}/`);
                    if (recursive) walk(full, `${prefix}${ent.name}/`);
                } else {
                    lines.push(`${prefix}${ent.name}`);
                }
            }
        };

        if (fs.statSync(abs).isDirectory()) walk(abs, "");
        else lines.push(path.relative(this.config.codebasePath, abs));

        const out = lines.sort().join("\n");
        this.tracker.log({
            type: "code_analysis",
            path: this.norm(rel),
            details: { after: out, toolName: "list_files" },
            status: "executed",
        });
        return out || "(empty)";
    }

    searchFiles(
        rootRel: string,
        globPattern: string,
        contentQuery?: string,
    ): string {
        this.assertNotExcluded(rootRel, "search_files");
        const rootAbs = this.resolveSafe(rootRel);
        if (!fs.existsSync(rootAbs))
            throw new Error(`search_files: root not found: ${rootRel}`);

        const results: string[] = [];
        const regexFromGlob = (g: string): RegExp => {
            const escaped = g
                .replace(/[.+^${}()|[\]\\]/g, "\\$&")
                .replace(/\*\*/g, "§§")
                .replace(/\*/g, "[^/\\\\]*")
                .replace(/§§/g, ".*")
                .replace(/\?/g, ".");
            return new RegExp(`^${escaped}$`, "i");
        };
        const nameRe = regexFromGlob(globPattern.replace(/\\/g, "/"));

        const walk = (dir: string) => {
            for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
                const full = path.join(dir, ent.name);
                const relP = path
                    .relative(this.config.codebasePath, full)
                    .split(path.sep)
                    .join("/");
                if (this.excluded(relP)) continue;
                if (ent.isDirectory()) walk(full);
                else if (nameRe.test(relP) || nameRe.test(ent.name)) {
                    if (contentQuery) {
                        if (!isProbablyTextFile(full)) continue;
                        const text = fs.readFileSync(full, "utf8");
                        if (!text.includes(contentQuery)) continue;
                    }
                    results.push(relP);
                }
            }
        };

        if (fs.statSync(rootAbs).isDirectory()) walk(rootAbs);
        else {
            const relP = path
                .relative(this.config.codebasePath, rootAbs)
                .split(path.sep)
                .join("/");
            results.push(relP);
        }

        const out = [...new Set(results)].sort().join("\n");
        this.tracker.log({
            type: "code_analysis",
            path: this.norm(rootRel),
            details: { after: out || "(no matches)", toolName: "search_files" },
            status: "executed",
        });
        return out || "(no matches)";
    }

    analyzeCodebase(rootRel: string): string {
        const rootAbs = this.resolveSafe(rootRel);
        if (!fs.existsSync(rootAbs))
            throw new Error(`analyze_codebase: not found: ${rootRel}`);

        let files = 0;
        let dirs = 0;
        const walk = (dir: string) => {
            for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
                const full = path.join(dir, ent.name);
                const relP = path.relative(this.config.codebasePath, full);
                if (this.excluded(relP)) continue;
                if (ent.isDirectory()) {
                    dirs++;
                    walk(full);
                } else {
                    files++;
                }
            }
        };
        if (fs.statSync(rootAbs).isDirectory()) walk(rootAbs);
        else files = 1;

        const summary = `Files: ${files} | Directories: ${dirs}`;
        this.tracker.log({
            type: "code_analysis",
            path: this.norm(rootRel),
            details: { after: summary, toolName: "analyze_codebase" },
            status: "executed",
        });
        return summary;
    }

    queueShell(command: string): string {
        if (!this.config.tools.allowShellExecution)
            throw new Error("Shell execution disabled");
        this.tracker.log({
            type: "tool_execute",
            path: "shell",
            details: { command, toolName: "execute_shell" },
            status: "pending",
        });
        return `Shell queued: ${command}`;
    }

    queueProjectScript(script: string): string {
        if (!/^[a-zA-Z0-9:_-]+$/.test(script))
            throw new Error(`Invalid package script name: ${script}`);
        const packagePath = this.resolveSafe("package.json");
        if (!fs.existsSync(packagePath))
            throw new Error("No package.json found in the workspace root");
        const packageJson = JSON.parse(fs.readFileSync(packagePath, "utf8")) as {
            scripts?: Record<string, string>;
        };
        if (!packageJson.scripts?.[script])
            throw new Error(`Package script not found: ${script}`);
        const runner = fs.existsSync(path.join(this.config.codebasePath, "bun.lock"))
            || fs.existsSync(path.join(this.config.codebasePath, "bun.lockb"))
            ? "bun"
            : "npm";
        return this.queueShell(`${runner} run ${script}`);
    }

    gitStatus(): string {
        return this.runGit(["status", "--short", "--branch"]);
    }

    gitDiff(): string {
        const unstaged = this.runGit(["diff", "--no-ext-diff", "--"]);
        const staged = this.runGit(["diff", "--cached", "--no-ext-diff", "--"]);
        return [staged, unstaged].filter(Boolean).join("\n") || "(no tracked changes)";
    }

    private runGit(args: string[]): string {
        const result = spawnSync("git", args, {
            cwd: this.config.codebasePath,
            encoding: "utf8",
            timeout: 10_000,
            maxBuffer: 4 * 1024 * 1024,
            windowsHide: true,
        });
        if (result.error) throw new Error(`git ${args[0]} failed: ${result.error.message}`);
        if (result.status !== 0) {
            throw new Error((result.stderr || `git ${args[0]} failed`).trim());
        }
        return result.stdout.trimEnd();
    }

    skillRoots(): string[] {
        const extra =
            process.env.SKILLS_DIRS?.split(/[;]/)
                .map((s) => s.trim())
                .filter(Boolean) ?? [];
        return [
            ...extra,
            path.join(homedir(), ".cursor/skills-cursor"),
            path.join(homedir(), ".claude/skills"),
        ];
    }

    listSkills(): string {
        const lines: string[] = [];
        for (const root of this.skillRoots()) {
            if (!fs.existsSync(root)) continue;
            const walk = (dir: string) => {
                for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
                    const full = path.join(dir, ent.name);
                    if (ent.isDirectory()) walk(full);
                    else if (ent.name === "SKILL.md") lines.push(full);
                }
            };
            walk(root);
        }
        const out = lines.sort().join("\n");
        this.tracker.log({
            type: "code_analysis",
            path: "skills",
            details: { after: out || "(none)", toolName: "list_skills" },
            status: "executed",
        });
        return out || "(none)";
    }

    readSkill(skillPath: string): string {
        const abs = path.isAbsolute(skillPath)
            ? path.normalize(skillPath)
            : path.normalize(path.resolve(this.config.codebasePath, skillPath));
        const allowed = this.skillRoots().some((root) => {
            const r = path.resolve(root);
            return abs === r || abs.startsWith(r + path.sep);
        });
        if (!allowed) throw new Error("read_skill: outside skill roots");
        const text = fs.readFileSync(abs, "utf8");
        this.tracker.log({
            type: "code_analysis",
            path: abs,
            details: { after: text, toolName: "read_skill" },
            status: "executed",
        });
        return text;
    }

    applyApprovedFromTracker(): { errors: string[]; outputs: string[] } {
        const errors: string[] = [];
        const outputs: string[] = [];
        const all = [...this.tracker.getActions()];
        const hasApprovedMutation = all.some(
            (action) => ["file_create", "file_modify", "file_delete", "folder_create", "tool_execute"]
                .includes(action.type) && action.status === "approved",
        );
        if (hasApprovedMutation) {
            const previousJournal = this.undoJournalPath();
            if (fs.existsSync(previousJournal)) fs.rmSync(previousJournal);
        }

        for (const a of all.filter(
            (x) => x.type === "folder_create" && x.status === "approved",
        )) {
            try {
                fs.mkdirSync(this.resolveSafe(a.path), { recursive: true });
            } catch (e) {
                errors.push(String(e));
            }
        }

        const fileOps = all
            .filter(
                (a) =>
                    (a.type === "file_create" ||
                        a.type === "file_modify" ||
                        a.type === "file_delete") &&
                    a.status === "approved",
            )
            .sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());

        const lastByPath = new Map<string, ActionLog>();
        for (const a of fileOps) lastByPath.set(this.norm(a.path), a);
        const firstByPath = new Map<string, ActionLog>();
        for (const a of fileOps) {
            const key = this.norm(a.path);
            if (!firstByPath.has(key)) firstByPath.set(key, a);
        }
        const failedFilePaths = new Set<string>();

        for (const [p, a] of lastByPath) {
            try {
                if (a.type === "file_delete")
                    fs.rmSync(this.resolveSafe(p), { force: true });
                else {
                    const target = this.resolveSafe(p);
                    fs.mkdirSync(path.dirname(target), { recursive: true });
                    fs.writeFileSync(target, a.details.after ?? "", "utf8");
                }
            } catch (e) {
                errors.push(String(e));
                failedFilePaths.add(p);
            }
        }

        const successfulFilePaths = [...firstByPath.keys()].filter(
            (filePath) => !failedFilePaths.has(filePath),
        );
        if (successfulFilePaths.length) {
            try {
                const undo = successfulFilePaths.map((filePath) => {
                    const first = firstByPath.get(filePath)!;
                    const last = lastByPath.get(filePath)!;
                    return {
                        path: filePath,
                        existedBefore: first.type !== "file_create",
                        before: first.details.before,
                        existsAfter: last.type !== "file_delete",
                        after: last.details.after,
                    };
                });
                const journalPath = this.undoJournalPath();
                fs.mkdirSync(path.dirname(journalPath), { recursive: true });
                fs.writeFileSync(
                    journalPath,
                    JSON.stringify({ workspace: path.resolve(this.config.codebasePath), files: undo }, null, 2),
                    { encoding: "utf8", mode: 0o600 },
                );
            } catch (e) {
                errors.push(`could not save undo snapshot: ${String(e)}`);
            }
        }

        for (const a of all.filter(
            (x) => x.type === "tool_execute" && x.status === "approved",
        )) {
            const cmd = a.details.command;
            if (!cmd) continue;
            const r = spawnSync(cmd, {
                shell: true,
                cwd: this.config.codebasePath,
                encoding: "utf8",
                maxBuffer: 16 * 1024 * 1024,
                timeout: 60_000,
                windowsHide: true,
            });
            if (r.error) {
                const output = [r.stdout, r.stderr].filter(Boolean).join("\n").trim();
                errors.push(
                    `shell command failed: ${cmd}: ${r.error.message}${output ? `\n${output}` : ""}`,
                );
            } else if (r.status !== 0) {
                errors.push(
                    `shell exit ${r.status ?? "unknown"}: ${cmd}${r.stderr ? `\n${r.stderr.trim()}` : ""}`,
                );
            }
            if (r.stdout?.trim()) {
                a.details.toolResult = r.stdout.trim();
                outputs.push(r.stdout.trim());
            }
        }

        return { errors, outputs };
    }

    undoLastApplied(): void {
        const journalPath = this.undoJournalPath();
        if (!fs.existsSync(journalPath)) {
            throw new Error("No saved file changes are available to undo for this workspace.");
        }
        const journal = JSON.parse(fs.readFileSync(journalPath, "utf8")) as {
            workspace: string;
            files: Array<{
                path: string;
                existedBefore: boolean;
                before?: string;
                existsAfter: boolean;
                after?: string;
            }>;
        };
        if (path.resolve(journal.workspace) !== path.resolve(this.config.codebasePath))
            throw new Error("Undo snapshot workspace does not match the selected workspace.");

        for (const file of journal.files) {
            const target = this.resolveSafe(file.path);
            const exists = fs.existsSync(target);
            const current = exists && fs.statSync(target).isFile()
                ? fs.readFileSync(target, "utf8")
                : undefined;
            if (exists !== file.existsAfter || current !== file.after)
                throw new Error(`Cannot undo ${file.path}: it changed after the approved operation.`);
        }

        for (const file of journal.files) {
            const target = this.resolveSafe(file.path);
            if (file.existedBefore) {
                fs.mkdirSync(path.dirname(target), { recursive: true });
                fs.writeFileSync(target, file.before ?? "", "utf8");
            } else if (fs.existsSync(target)) {
                fs.rmSync(target);
            }
        }
        fs.rmSync(journalPath);
    }

    clearStaging(): void {
        this.overlay.clear()
        this.deleted.clear()
    }
}