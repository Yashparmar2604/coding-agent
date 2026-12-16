import type { TelegramConfig } from "./config.ts";
import { sendTelegramMessage, sendTelegramTyping, TelegramChunkWriter } from "./client.ts";
import { streamPublicResponse } from "./responder.ts";

const MAX_MESSAGE_LENGTH = 4000;
const LONG_POLL_SECONDS = 30;
const RATE_WINDOW_MS = 60_000;

function asRecord(value: unknown): Record<string, unknown> | undefined {
    return typeof value === "object" && value !== null
        ? value as Record<string, unknown>
        : undefined;
}

function telegramError(payload: unknown, status: number): string {
    const description = asRecord(payload)?.description;
    return typeof description === "string"
        ? `Telegram API request failed (${status}): ${description.slice(0, 500)}`
        : `Telegram API request failed with HTTP ${status}.`;
}

export class PublicRequestRateLimiter {
    private readonly userRequests = new Map<string, number[]>();
    private readonly userNotices = new Map<string, number>();
    private globalRequests: number[] = [];
    private readonly userRequestsPerMinute: number;
    private readonly globalRequestsPerMinute: number;

    constructor(userRequestsPerMinute = 3, globalRequestsPerMinute = 10) {
        this.userRequestsPerMinute = userRequestsPerMinute;
        this.globalRequestsPerMinute = globalRequestsPerMinute;
    }

    check(userId: string, now: number): "allowed" | "user_limit" | "global_limit" {
        this.globalRequests = this.globalRequests.filter((timestamp) => now - timestamp < RATE_WINDOW_MS);
        for (const [id, timestamps] of this.userRequests) {
            const recent = timestamps.filter((timestamp) => now - timestamp < RATE_WINDOW_MS);
            if (recent.length) this.userRequests.set(id, recent);
            else this.userRequests.delete(id);
        }
        for (const [id, timestamp] of this.userNotices) {
            if (now - timestamp >= RATE_WINDOW_MS) this.userNotices.delete(id);
        }

        if (this.globalRequests.length >= this.globalRequestsPerMinute) return "global_limit";
        const requests = this.userRequests.get(userId) ?? [];
        if (requests.length >= this.userRequestsPerMinute) return "user_limit";

        requests.push(now);
        this.userRequests.set(userId, requests);
        this.globalRequests.push(now);
        return "allowed";
    }

    shouldNotifyUserLimit(userId: string, now: number): boolean {
        if (this.userNotices.has(userId)) return false;
        this.userNotices.set(userId, now);
        return true;
    }
}

export interface TelegramResponderDependencies {
    generateResponse?: (message: string, onText: (delta: string) => Promise<void>) => Promise<void>;
    sendMessage?: (config: TelegramConfig, userId: string, text: string) => Promise<void>;
    sendTyping?: (config: TelegramConfig, userId: string) => Promise<void>;
    rateLimiter?: PublicRequestRateLimiter;
    now?: () => number;
}

export async function respondToTelegramUpdate(
    updateValue: unknown,
    config: TelegramConfig,
    dependencies: TelegramResponderDependencies = {},
): Promise<void> {
    const update = asRecord(updateValue);
    const message = asRecord(update?.message);
    const sender = asRecord(message?.from);
    const chat = asRecord(message?.chat);
    const senderId = sender?.id;
    if (
        chat?.type !== "private"
        || typeof senderId !== "number"
        || !Number.isSafeInteger(senderId)
    ) return;

    const userId = String(senderId);
    if (!config.allowAllUsers && !config.allowedUserIds.has(userId)) {
        console.warn(`Ignored Telegram message from user ID ${userId}; add it to TELEGRAM_ALLOWED_USER_IDS to allow it.`);
        return;
    }

    const send = dependencies.sendMessage ?? sendTelegramMessage;
    const now = dependencies.now ?? Date.now;
    const limiter = dependencies.rateLimiter ?? new PublicRequestRateLimiter();
    const decision = limiter.check(userId, now());
    if (decision === "global_limit") return;
    if (decision === "user_limit") {
        if (limiter.shouldNotifyUserLimit(userId, now()))
            await send(config, userId, "You have reached the bot's request limit. Please try again in a minute.");
        return;
    }

    const text = typeof message?.text === "string" ? message.text.trim() : "";
    if (!text) {
        await send(config, userId, "Please send a text message; I can’t process attachments yet.");
        return;
    }
    if (text.length > MAX_MESSAGE_LENGTH) {
        await send(config, userId, "That message is too long. Please keep it under 4,000 characters.");
        return;
    }

    const command = text.split(/\s+/, 1)[0]?.split("@", 1)[0]?.toLowerCase();
    if (command === "/start" || command === "/help") {
        await send(
            config,
            userId,
            "Send me a question or ask me to generate code. I’ll reply here; I cannot access or change files on the computer running this bot.",
        );
        return;
    }

    const sendTyping = dependencies.sendTyping ?? sendTelegramTyping;
    let typingInFlight = false;
    const updateTyping = async () => {
        if (typingInFlight) return;
        typingInFlight = true;
        try {
            await sendTyping(config, userId);
        } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            console.warn(`Telegram typing indicator failed: ${detail}`);
        } finally {
            typingInFlight = false;
        }
    };
    await updateTyping();
    const typingTimer = setInterval(() => { void updateTyping(); }, 4000);
    const writer = new TelegramChunkWriter(config, userId, send);
    let generationError: unknown;
    let generationFailed = false;
    try {
        const generate = dependencies.generateResponse ?? streamPublicResponse;
        await generate(text, (delta) => writer.write(delta));
    } catch (error) {
        generationFailed = true;
        generationError = error;
    } finally {
        clearInterval(typingTimer);
    }
    await writer.flush();
    if (generationFailed) {
        const error = generationError;
        const detail = error instanceof Error ? error.message : String(error);
        console.error(`Telegram response failed: ${detail}`);
        await send(config, userId, "I couldn’t generate a response just now. Please try again later.");
        return;
    }
}

export interface TelegramPollingOptions extends TelegramResponderDependencies {
    fetcher?: typeof fetch;
    signal?: AbortSignal;
    offset?: number;
}

export async function pollTelegramOnce(
    config: TelegramConfig,
    options: TelegramPollingOptions = {},
): Promise<{ processed: number; nextOffset?: number }> {
    const params = new URLSearchParams({
        timeout: String(LONG_POLL_SECONDS),
        allowed_updates: JSON.stringify(["message"]),
    });
    if (options.offset !== undefined) params.set("offset", String(options.offset));

    const response = await (options.fetcher ?? fetch)(
        `https://api.telegram.org/bot${config.botToken}/getUpdates?${params}`,
        { signal: options.signal },
    );
    const payload: unknown = await response.json();
    const root = asRecord(payload);
    if (!response.ok || root?.ok !== true)
        throw new Error(telegramError(payload, response.status));
    if (!Array.isArray(root.result))
        throw new Error("Telegram API returned an invalid updates response.");

    let processed = 0;
    let nextOffset = options.offset;
    for (const updateValue of root.result) {
        const update = asRecord(updateValue);
        const updateId = update?.update_id;
        if (typeof updateId !== "number" || !Number.isSafeInteger(updateId) || updateId < 0)
            throw new Error("Telegram API returned an update with an invalid ID.");

        await respondToTelegramUpdate(updateValue, config, options);
        nextOffset = updateId + 1;
        processed++;
    }
    return { processed, nextOffset };
}

export async function runTelegramPolling(
    config: TelegramConfig,
    signal: AbortSignal,
    rateLimiter = new PublicRequestRateLimiter(),
): Promise<void> {
    let offset: number | undefined;
    while (!signal.aborted) {
        try {
            const result = await pollTelegramOnce(config, {
                signal,
                offset,
                rateLimiter,
            });
            offset = result.nextOffset ?? offset;
        } catch (error) {
            if (signal.aborted) return;
            throw error;
        }
    }
}
