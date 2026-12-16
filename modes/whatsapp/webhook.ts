import { createHmac, timingSafeEqual } from "node:crypto";
import {
    createServer,
    type IncomingMessage,
    type Server,
    type ServerResponse,
} from "node:http";
import { normalizeWhatsAppNumber } from "./config.ts";
import { WhatsAppInbox, WhatsAppInboxFullError } from "./inbox.ts";

const WEBHOOK_PATH = "/webhook";
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_MESSAGE_LENGTH = 4000;

interface IncomingTextMessage {
    id: string;
    from: string;
    text: string;
    receivedAt: string;
}

interface WebhookConfig {
    appSecret: string;
    verifyToken: string;
    allowedFrom: Set<string>;
}

class HttpError extends Error {
    readonly status: number;

    constructor(status: number, message: string) {
        super(message);
        this.status = status;
    }
}

function constantTimeEqual(left: string, right: string): boolean {
    const a = Buffer.from(left, "utf8");
    const b = Buffer.from(right, "utf8");
    return a.length === b.length && timingSafeEqual(a, b);
}

export function verifyWhatsAppSignature(
    body: Buffer,
    signature: string | undefined,
    appSecret: string,
): boolean {
    const match = signature?.match(/^sha256=([a-f\d]{64})$/i);
    if (!match) return false;
    const received = Buffer.from(match[1]!, "hex");
    const expected = createHmac("sha256", appSecret).update(body).digest();
    return received.length === expected.length && timingSafeEqual(received, expected);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
    return typeof value === "object" && value !== null
        ? value as Record<string, unknown>
        : undefined;
}

export function extractWhatsAppTextMessages(payload: unknown): IncomingTextMessage[] {
    const root = asRecord(payload);
    if (root?.object !== "whatsapp_business_account" || !Array.isArray(root.entry))
        return [];

    const messages: IncomingTextMessage[] = [];
    for (const entryValue of root.entry) {
        const entry = asRecord(entryValue);
        if (!Array.isArray(entry?.changes)) continue;
        for (const changeValue of entry.changes) {
            const change = asRecord(changeValue);
            const value = asRecord(change?.value);
            if (!Array.isArray(value?.messages)) continue;
            for (const messageValue of value.messages) {
                const message = asRecord(messageValue);
                const text = asRecord(message?.text);
                if (
                    message?.type !== "text"
                    || typeof message.id !== "string"
                    || typeof message.from !== "string"
                    || typeof text?.body !== "string"
                    || !text.body.trim()
                    || text.body.length > MAX_MESSAGE_LENGTH
                ) continue;

                let from: string;
                try {
                    from = normalizeWhatsAppNumber(message.from);
                } catch {
                    continue;
                }
                const timestamp = typeof message.timestamp === "string"
                    ? Number(message.timestamp)
                    : NaN;
                const receivedAt = Number.isFinite(timestamp)
                    ? new Date(timestamp * 1000).toISOString()
                    : new Date().toISOString();
                messages.push({ id: message.id, from, text: text.body, receivedAt });
            }
        }
    }
    return messages;
}

async function readBody(request: IncomingMessage): Promise<Buffer> {
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const chunk of request) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        length += buffer.length;
        if (length > MAX_BODY_BYTES) throw new HttpError(413, "Request body too large.");
        chunks.push(buffer);
    }
    return Buffer.concat(chunks);
}

function respond(response: ServerResponse, status: number, body: string): void {
    response.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
    response.end(body);
}

async function handleWebhook(
    request: IncomingMessage,
    response: ServerResponse,
    config: WebhookConfig,
    inbox: WhatsAppInbox,
): Promise<void> {
    const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
    if (url.pathname !== WEBHOOK_PATH) {
        respond(response, 404, "Not found.");
        return;
    }

    if (request.method === "GET") {
        const mode = url.searchParams.get("hub.mode");
        const token = url.searchParams.get("hub.verify_token");
        const challenge = url.searchParams.get("hub.challenge");
        if (mode !== "subscribe" || !token || !constantTimeEqual(token, config.verifyToken) || !challenge) {
            respond(response, 403, "Webhook verification failed.");
            return;
        }
        respond(response, 200, challenge);
        return;
    }

    if (request.method !== "POST") {
        respond(response, 405, "Method not allowed.");
        return;
    }

    const body = await readBody(request);
    const signature = request.headers["x-hub-signature-256"];
    if (!verifyWhatsAppSignature(body, typeof signature === "string" ? signature : undefined, config.appSecret)) {
        respond(response, 401, "Invalid webhook signature.");
        return;
    }

    let payload: unknown;
    try {
        payload = JSON.parse(body.toString("utf8"));
    } catch {
        throw new HttpError(400, "Invalid JSON payload.");
    }

    let queued = 0;
    for (const message of extractWhatsAppTextMessages(payload)) {
        if (!config.allowedFrom.has(message.from)) continue;
        if (inbox.enqueue(message)) queued++;
    }
    if (queued) console.info(`Queued ${queued} allowlisted WhatsApp task(s).`);
    respond(response, 200, "EVENT_RECEIVED");
}

export function createWhatsAppWebhookServer(
    config: WebhookConfig,
    inbox: WhatsAppInbox,
): Server {
    return createServer((request, response) => {
        void handleWebhook(request, response, config, inbox).catch((error: unknown) => {
            const status = error instanceof HttpError
                ? error.status
                : error instanceof WhatsAppInboxFullError ? 503 : 500;
            const message = error instanceof Error ? error.message : String(error);
            console.error(`WhatsApp webhook error (${status}): ${message}`);
            if (!response.headersSent) respond(response, status, status === 500 ? "Internal server error." : message);
            else response.destroy();
        });
    });
}

export async function serveWhatsAppWebhook(): Promise<void> {
    const { getWhatsAppConfig } = await import("./config.ts");
    const config = getWhatsAppConfig();
    const server = createWhatsAppWebhookServer(config, new WhatsAppInbox());

    await new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => reject(error);
        server.once("error", onError);
        server.listen(config.port, "127.0.0.1", () => {
            server.removeListener("error", onError);
            resolve();
        });
    });

    console.log(`WhatsApp webhook listening at http://127.0.0.1:${config.port}${WEBHOOK_PATH}`);
    console.log("Expose this endpoint through an HTTPS tunnel or reverse proxy for Meta webhooks. Press Ctrl+C to stop.");
    await new Promise<void>((resolve) => {
        const stop = () => server.close(() => resolve());
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
        server.once("close", resolve);
    });
}
