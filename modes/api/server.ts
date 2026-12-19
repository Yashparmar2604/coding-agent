import {
    createServer,
    type IncomingMessage,
    type Server,
    type ServerResponse,
} from "node:http";
import { getAgentModal } from "../../ai/ai.config.ts";
import {
    generatePublicAgentTurn,
    parseAgentMessages,
    type AgentMode,
    type AgentMessage,
} from "./agent.ts";
import { getTelegramConfig } from "../telegram/config.ts";
import { PublicRequestRateLimiter, runTelegramPolling } from "../telegram/poller.ts";
import { generatePublicAnswer } from "../telegram/responder.ts";

const MAX_BODY_BYTES = 16 * 1024;
const MAX_AGENT_BODY_BYTES = 96 * 1024;
const MAX_PROMPT_LENGTH = 4000;

interface ApiServerOptions {
    rateLimiter?: PublicRequestRateLimiter;
    agentRateLimiter?: PublicRequestRateLimiter;
    generateAnswer?: (prompt: string) => Promise<string>;
    generateAgentTurn?: (messages: AgentMessage[], mode: AgentMode) => Promise<{
        content: string;
        toolCalls: unknown[];
    }>;
}

class ApiRequestError extends Error {
    readonly status: number;

    constructor(status: number, message: string) {
        super(message);
        this.status = status;
    }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
    return typeof value === "object" && value !== null
        ? value as Record<string, unknown>
        : undefined;
}

function sendJson(response: ServerResponse, status: number, payload: unknown): void {
    response.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
    });
    response.end(JSON.stringify(payload));
}

async function readBody(request: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<Buffer> {
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const chunk of request) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        length += buffer.length;
        if (length > maxBytes) throw new ApiRequestError(413, "Request body is too large.");
        chunks.push(buffer);
    }
    return Buffer.concat(chunks);
}

function requestIdentity(request: IncomingMessage): string {
    const forwarded = request.headers["x-forwarded-for"];
    const addresses = typeof forwarded === "string"
        ? forwarded.split(",").map((address) => address.trim()).filter(Boolean)
        : [];
    const candidate = addresses[addresses.length - 1];
    return candidate
        ? `ip:${candidate.slice(0, 100)}`
        : `ip:${request.socket.remoteAddress ?? "unknown"}`;
}

async function handleRequest(
    request: IncomingMessage,
    response: ServerResponse,
    rateLimiter: PublicRequestRateLimiter,
    agentRateLimiter: PublicRequestRateLimiter,
    generateAnswer: (prompt: string) => Promise<string>,
    generateAgentTurn: (messages: AgentMessage[], mode: AgentMode) => Promise<{
        content: string;
        toolCalls: unknown[];
    }>,
): Promise<void> {
    const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
    if (request.method === "GET" && url.pathname === "/health") {
        sendJson(response, 200, { ok: true });
        return;
    }
    if (request.method === "POST" && url.pathname === "/v1/agent/turn") {
        const contentType = request.headers["content-type"];
        if (typeof contentType !== "string" || !contentType.toLowerCase().startsWith("application/json"))
            throw new ApiRequestError(415, "Content-Type must be application/json.");

        let payload: unknown;
        try {
            payload = JSON.parse((await readBody(request, MAX_AGENT_BODY_BYTES)).toString("utf8"));
        } catch (error) {
            if (error instanceof ApiRequestError) throw error;
            throw new ApiRequestError(400, "Invalid JSON request.");
        }
        const requestPayload = asRecord(payload);
        const modeValue = requestPayload?.mode;
        if (modeValue !== undefined && modeValue !== "agent" && modeValue !== "plan")
            throw new ApiRequestError(400, "Mode must be agent or plan.");
        const mode: AgentMode = modeValue === "plan" ? "plan" : "agent";
        let messages: AgentMessage[];
        try {
            messages = parseAgentMessages(requestPayload?.messages, mode);
        } catch (error) {
            throw new ApiRequestError(400, error instanceof Error ? error.message : "Invalid agent messages.");
        }

        const decision = agentRateLimiter.check(requestIdentity(request), Date.now());
        if (decision !== "allowed") {
            response.setHeader("retry-after", "60");
            throw new ApiRequestError(429, "Agent request limit reached. Try again in a minute.");
        }

        const turn = await generateAgentTurn(messages, mode);
        sendJson(response, 200, turn);
        return;
    }
    if (request.method !== "POST" || url.pathname !== "/v1/answer") {
        sendJson(response, 404, { error: "Not found." });
        return;
    }

    const contentType = request.headers["content-type"];
    if (typeof contentType !== "string" || !contentType.toLowerCase().startsWith("application/json"))
        throw new ApiRequestError(415, "Content-Type must be application/json.");

    let payload: unknown;
    try {
        payload = JSON.parse((await readBody(request)).toString("utf8"));
    } catch (error) {
        if (error instanceof ApiRequestError) throw error;
        throw new ApiRequestError(400, "Invalid JSON request.");
    }
    const prompt = asRecord(payload)?.prompt;
    if (typeof prompt !== "string" || !prompt.trim())
        throw new ApiRequestError(400, "A non-empty prompt is required.");
    if (prompt.length > MAX_PROMPT_LENGTH)
        throw new ApiRequestError(413, `Prompt must be no more than ${MAX_PROMPT_LENGTH} characters.`);

    const decision = rateLimiter.check(requestIdentity(request), Date.now());
    if (decision !== "allowed") {
        response.setHeader("retry-after", "60");
        throw new ApiRequestError(429, "Request limit reached. Try again in a minute.");
    }

    const answer = await generateAnswer(prompt.trim());
    sendJson(response, 200, { answer });
}

export function createPublicApiServer(options: ApiServerOptions = {}): Server {
    const rateLimiter = options.rateLimiter ?? new PublicRequestRateLimiter();
    const agentRateLimiter = options.agentRateLimiter ?? new PublicRequestRateLimiter(12, 60);
    const generateAnswer = options.generateAnswer ?? generatePublicAnswer;
    const generateAgentTurn = options.generateAgentTurn ?? generatePublicAgentTurn;
    const server = createServer((request, response) => {
        void handleRequest(
            request,
            response,
            rateLimiter,
            agentRateLimiter,
            generateAnswer,
            generateAgentTurn,
        ).catch((error: unknown) => {
            const status = error instanceof ApiRequestError ? error.status : 502;
            if (status >= 500) {
                const detail = error instanceof Error ? error.message : String(error);
                console.error(`Hosted answer request failed: ${detail}`);
            }
            if (!response.headersSent) {
                const message = error instanceof ApiRequestError
                    ? error.message
                    : "The answer service is temporarily unavailable.";
                sendJson(response, status, { error: message });
            } else {
                response.destroy();
            }
        });
    });
    server.headersTimeout = 10_000;
    server.requestTimeout = 15_000;
    server.keepAliveTimeout = 5_000;
    return server;
}

export async function servePublicApi(): Promise<void> {
    const portText = process.env.PORT?.trim() || "3000";
    const port = Number(portText);
    if (!Number.isInteger(port) || port < 1 || port > 65535)
        throw new Error("PORT must be an integer from 1 to 65535.");
    getAgentModal();

    const rateLimiter = new PublicRequestRateLimiter();
    const server = createPublicApiServer({ rateLimiter });
    await new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => reject(error);
        server.once("error", onError);
        server.listen(port, "0.0.0.0", () => {
            server.removeListener("error", onError);
            resolve();
        });
    });

    console.log(`Public answer API listening on port ${port}.`);
    const controller = new AbortController();
    let stopping = false;
    let botPromise: Promise<void> | undefined;
    const stop = () => {
        if (stopping) return;
        stopping = true;
        controller.abort();
        server.close();
    };
    const closed = new Promise<void>((resolve) => server.once("close", resolve));
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);

    if (process.env.TELEGRAM_BOT_TOKEN?.trim()) {
        botPromise = runTelegramPolling(getTelegramConfig(), controller.signal, rateLimiter).catch((error: unknown) => {
            const detail = error instanceof Error ? error.message : String(error);
            console.error(`Telegram polling stopped: ${detail}`);
            process.exitCode = 1;
            stop();
        });
        console.log("Telegram polling started in the same service.");
    } else {
        console.warn("TELEGRAM_BOT_TOKEN is not set; the HTTP API will run without Telegram polling.");
    }

    await closed;
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    await botPromise;
}
