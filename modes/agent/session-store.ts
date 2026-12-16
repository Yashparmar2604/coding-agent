import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { homedir } from "node:os";

export interface AgentSession {
    id: string;
    createdAt: string;
    workspace: string;
    prompt: string;
    response: string;
    applied: boolean;
}

function sessionFile(): string {
    return path.join(homedir(), ".cli-tool", "sessions.json");
}

export function listSessions(): AgentSession[] {
    const file = sessionFile();
    if (!fs.existsSync(file)) return [];
    const value: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!Array.isArray(value)) throw new Error(`Invalid session history file: ${file}`);
    return value as AgentSession[];
}

export function clearSessions(): void {
    const file = sessionFile();
    if (fs.existsSync(file)) fs.rmSync(file);
}

export function findSession(id: string): AgentSession {
    const session = listSessions().find((item) => item.id === id);
    if (!session) throw new Error(`Session not found: ${id}`);
    return session;
}

export function saveSession(
    session: Omit<AgentSession, "id" | "createdAt">,
): AgentSession {
    const file = sessionFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const record: AgentSession = {
        ...session,
        id: randomUUID(),
        createdAt: new Date().toISOString(),
    };
    const sessions = [...listSessions(), record].slice(-50);
    const temporary = `${file}.${record.id}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(sessions, null, 2), {
        encoding: "utf8",
        mode: 0o600,
    });
    fs.renameSync(temporary, file);
    return record;
}

