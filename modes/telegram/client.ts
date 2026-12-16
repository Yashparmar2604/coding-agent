import type { TelegramConfig } from "./config.ts";

const TELEGRAM_MESSAGE_LIMIT = 3900;
const TELEGRAM_STREAM_CHUNK_SIZE = 1200;

function splitMessage(text: string): string[] {
    const chunks: string[] = [];
    let chunk = "";
    for (const character of text) {
        if (chunk.length + character.length > TELEGRAM_MESSAGE_LIMIT) {
            chunks.push(chunk);
            chunk = "";
        }
        chunk += character;
    }
    if (chunk) chunks.push(chunk);
    return chunks.length ? chunks : ["(empty response)"];
}

function takeStreamChunk(text: string): { chunk: string; rest: string } | undefined {
    let length = 0;
    let characterEnd = 0;
    for (const character of text) {
        if (length + character.length > TELEGRAM_STREAM_CHUNK_SIZE) break;
        length += character.length;
        characterEnd += character.length;
    }
    if (length < TELEGRAM_STREAM_CHUNK_SIZE) return undefined;

    let cut = characterEnd;
    const candidate = text.slice(0, cut);
    const boundary = Math.max(candidate.lastIndexOf("\n"), candidate.lastIndexOf(" "));
    if (boundary >= TELEGRAM_STREAM_CHUNK_SIZE * 0.65) cut = boundary + 1;
    return { chunk: text.slice(0, cut), rest: text.slice(cut) };
}

async function callTelegramMethod(
    config: TelegramConfig,
    method: string,
    body: Record<string, string>,
    fetcher: typeof fetch = fetch,
): Promise<void> {
    const response = await fetcher(
        `https://api.telegram.org/bot${config.botToken}/${method}`,
        {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(15_000),
        },
    );
    const payload: unknown = await response.json();
    const result = typeof payload === "object" && payload !== null
        ? payload as Record<string, unknown>
        : undefined;
    if (!response.ok || result?.ok !== true) {
        const description = typeof result?.description === "string"
            ? `: ${result.description.slice(0, 500)}`
            : "";
        throw new Error(`Telegram ${method} failed with HTTP ${response.status}${description}`);
    }
}

function assertRecipientAllowed(config: TelegramConfig, userId: string): void {
    if (!config.allowAllUsers && !config.allowedUserIds.has(userId))
        throw new Error("Refusing to send a Telegram response to a user outside TELEGRAM_ALLOWED_USER_IDS.");
}

export async function sendTelegramTyping(
    config: TelegramConfig,
    userId: string,
    fetcher: typeof fetch = fetch,
): Promise<void> {
    assertRecipientAllowed(config, userId);
    await callTelegramMethod(config, "sendChatAction", {
        chat_id: userId,
        action: "typing",
    }, fetcher);
}

export async function sendTelegramMessage(
    config: TelegramConfig,
    userId: string,
    text: string,
    fetcher: typeof fetch = fetch,
): Promise<void> {
    assertRecipientAllowed(config, userId);
    for (const chunk of splitMessage(text)) {
        await callTelegramMethod(config, "sendMessage", { chat_id: userId, text: chunk }, fetcher);
    }
}

export class TelegramChunkWriter {
    private buffer = "";
    private readonly config: TelegramConfig;
    private readonly userId: string;
    private readonly send: (config: TelegramConfig, userId: string, text: string) => Promise<void>;

    constructor(
        config: TelegramConfig,
        userId: string,
        send: (config: TelegramConfig, userId: string, text: string) => Promise<void> = sendTelegramMessage,
    ) {
        this.config = config;
        this.userId = userId;
        this.send = send;
    }

    async write(delta: string): Promise<void> {
        this.buffer += delta;
        let next = takeStreamChunk(this.buffer);
        while (next) {
            this.buffer = next.rest;
            await this.send(this.config, this.userId, next.chunk);
            next = takeStreamChunk(this.buffer);
        }
    }

    async flush(): Promise<void> {
        if (!this.buffer) return;
        const remaining = this.buffer;
        this.buffer = "";
        await this.send(this.config, this.userId, remaining);
    }
}
