import fs from "node:fs";
import path from "node:path";
import { homedir } from "node:os";

export type WhatsAppTaskStatus = "pending" | "processing" | "reply_pending" | "completed";

export interface WhatsAppTask {
    id: string;
    from: string;
    text: string;
    receivedAt: string;
    status: WhatsAppTaskStatus;
    response?: string;
}

export class WhatsAppInboxFullError extends Error {
    constructor() {
        super("WhatsApp inbox is full; process or remove pending tasks before accepting more.");
        this.name = "WhatsAppInboxFullError";
    }
}

function isWhatsAppTask(value: unknown): value is WhatsAppTask {
    if (typeof value !== "object" || value === null) return false;
    const item = value as Record<string, unknown>;
    return typeof item.id === "string"
        && typeof item.from === "string"
        && typeof item.text === "string"
        && typeof item.receivedAt === "string"
        && ["pending", "processing", "reply_pending", "completed"].includes(String(item.status))
        && (item.response === undefined || typeof item.response === "string");
}

export class WhatsAppInbox {
    private readonly filePath: string;

    constructor(filePath = path.join(homedir(), ".cli-tool", "whatsapp-inbox.json")) {
        this.filePath = filePath;
    }

    list(): WhatsAppTask[] {
        if (!fs.existsSync(this.filePath)) return [];
        const content: unknown = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
        if (!Array.isArray(content) || !content.every(isWhatsAppTask))
            throw new Error(`Invalid WhatsApp inbox file: ${this.filePath}`);
        return content;
    }

    get(id: string): WhatsAppTask {
        const task = this.list().find((item) => item.id === id);
        if (!task) throw new Error(`WhatsApp task not found: ${id}`);
        return task;
    }

    enqueue(task: Omit<WhatsAppTask, "status">): boolean {
        const tasks = this.list();
        if (tasks.some((item) => item.id === task.id)) return false;

        const pending = tasks.filter((item) => item.status !== "completed");
        if (pending.length >= 100) throw new WhatsAppInboxFullError();
        const history = tasks.filter((item) => item.status === "completed").slice(-100);
        this.write([...pending, { ...task, status: "pending" }, ...history]);
        return true;
    }

    update(
        id: string,
        changes: Partial<Pick<WhatsAppTask, "status" | "response">>,
    ): WhatsAppTask {
        const tasks = this.list();
        const index = tasks.findIndex((item) => item.id === id);
        if (index < 0) throw new Error(`WhatsApp task not found: ${id}`);
        const updated = { ...tasks[index]!, ...changes };
        tasks[index] = updated;
        this.write(tasks);
        return updated;
    }

    private write(tasks: WhatsAppTask[]): void {
        fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
        const temporary = `${this.filePath}.${process.pid}.tmp`;
        fs.writeFileSync(temporary, JSON.stringify(tasks, null, 2), {
            encoding: "utf8",
            mode: 0o600,
        });
        fs.renameSync(temporary, this.filePath);
    }
}
