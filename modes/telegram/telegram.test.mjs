import assert from "node:assert/strict";
import test from "node:test";
import { getTelegramConfig } from "./config.ts";
import {
    sendTelegramMessage,
    sendTelegramTyping,
    TelegramChunkWriter,
} from "./client.ts";
import {
    pollTelegramOnce,
    respondToTelegramUpdate,
    PublicRequestRateLimiter,
} from "./poller.ts";

test("loads a bot token and supports public or numeric-ID access", () => {
    const config = getTelegramConfig({
        TELEGRAM_BOT_TOKEN: "123:token",
        TELEGRAM_ALLOWED_USER_IDS: "*",
    });
    assert.equal(config.allowAllUsers, true);

    const restricted = getTelegramConfig({
        TELEGRAM_BOT_TOKEN: "123:token",
        TELEGRAM_ALLOWED_USER_IDS: "12345, 67890",
    });
    assert.deepEqual([...restricted.allowedUserIds], ["12345", "67890"]);
    assert.equal(restricted.allowAllUsers, false);
    assert.throws(
        () => getTelegramConfig({
            TELEGRAM_BOT_TOKEN: "123:token",
            TELEGRAM_ALLOWED_USER_IDS: "*,12345",
        }),
        /numeric Telegram user IDs/,
    );
    assert.throws(() => getTelegramConfig({}), /TELEGRAM_BOT_TOKEN is required/);
});

test("automatically replies to a private request with generated content", async () => {
    const sent = [];
    const prompts = [];
    const typing = [];
    await respondToTelegramUpdate(
        {
            update_id: 100,
            message: {
                from: { id: 12345 },
                chat: { id: 12345, type: "private" },
                text: "Generate an HTML page",
            },
        },
        { botToken: "123:token", allowedUserIds: new Set(), allowAllUsers: true },
        {
            generateResponse: async (message, onText) => {
                prompts.push(message);
                await onText("```html\n<h1>Hello</h1>\n```");
            },
            sendMessage: async (_config, userId, text) => sent.push({ userId, text }),
            sendTyping: async (_config, userId) => typing.push(userId),
            rateLimiter: new PublicRequestRateLimiter(),
            now: () => 1000,
        },
    );

    assert.deepEqual(prompts, ["Generate an HTML page"]);
    assert.deepEqual(sent, [{
        userId: "12345",
        text: "```html\n<h1>Hello</h1>\n```",
    }]);
    assert.deepEqual(typing, ["12345"]);
});

test("sends response chunks while generation is still streaming", async () => {
    const sent = [];
    await respondToTelegramUpdate(
        {
            message: {
                from: { id: 12345 },
                chat: { id: 12345, type: "private" },
                text: "Generate a large HTML page",
            },
        },
        { botToken: "123:token", allowedUserIds: new Set(), allowAllUsers: true },
        {
            generateResponse: async (_message, onText) => {
                await onText("a".repeat(1200));
                assert.equal(sent.length, 1);
                await onText("b".repeat(1200));
                assert.equal(sent.length, 2);
            },
            sendMessage: async (_config, userId, text) => sent.push({ userId, text }),
            sendTyping: async () => {},
            rateLimiter: new PublicRequestRateLimiter(),
            now: () => 1000,
        },
    );

    assert.deepEqual(sent.map((part) => part.text.length), [1200, 1200]);
});

test("does not respond to group messages or users outside a configured allowlist", async () => {
    let generated = false;
    let sent = false;
    const config = {
        botToken: "123:token",
        allowedUserIds: new Set(["12345"]),
        allowAllUsers: false,
    };
    const dependencies = {
        generateResponse: async () => {
            generated = true;
            return "answer";
        },
        sendMessage: async () => { sent = true; },
        rateLimiter: new PublicRequestRateLimiter(),
        now: () => 1000,
    };

    await respondToTelegramUpdate({
        message: {
            from: { id: 12345 },
            chat: { id: -10, type: "group" },
            text: "hello",
        },
    }, config, dependencies);
    await respondToTelegramUpdate({
        message: {
            from: { id: 99999 },
            chat: { id: 99999, type: "private" },
            text: "hello",
        },
    }, config, dependencies);

    assert.equal(generated, false);
    assert.equal(sent, false);
});

test("limits public requests per user and per minute", async () => {
    const sent = [];
    let generated = 0;
    const config = { botToken: "123:token", allowedUserIds: new Set(), allowAllUsers: true };
    const rateLimiter = new PublicRequestRateLimiter();
    const dependencies = {
        generateResponse: async (_message, onText) => {
            generated++;
            await onText("answer");
        },
        sendMessage: async (_config, userId, text) => sent.push({ userId, text }),
        sendTyping: async () => {},
        rateLimiter,
        now: () => 1000,
    };

    for (let index = 0; index < 4; index++) {
        await respondToTelegramUpdate({
            message: {
                from: { id: 12345 },
                chat: { id: 12345, type: "private" },
                text: `Question ${index}`,
            },
        }, config, dependencies);
    }

    assert.equal(generated, 3);
    assert.equal(sent.length, 4);
    assert.match(sent[3].text, /request limit/);
});

test("global rate limit caps requests across different public users", async () => {
    let generated = 0;
    const config = { botToken: "123:token", allowedUserIds: new Set(), allowAllUsers: true };
    const dependencies = {
        generateResponse: async (_message, onText) => {
            generated++;
            await onText("answer");
        },
        sendMessage: async () => {},
        sendTyping: async () => {},
        rateLimiter: new PublicRequestRateLimiter(),
        now: () => 1000,
    };

    for (let id = 10000; id < 10011; id++) {
        await respondToTelegramUpdate({
            message: {
                from: { id },
                chat: { id, type: "private" },
                text: "Question",
            },
        }, config, dependencies);
    }

    assert.equal(generated, 10);
});

test("long polling replies to updates and advances only its in-memory offset", async () => {
    const sent = [];
    const urls = [];
    const config = { botToken: "123:token", allowedUserIds: new Set(), allowAllUsers: true };
    const options = {
        fetcher: async (input) => {
            urls.push(String(input));
            const result = String(input).includes("offset=301")
                ? []
                : [{
                    update_id: 300,
                    message: {
                        from: { id: 54321 },
                        chat: { id: 54321, type: "private" },
                        text: "Write HTML",
                    },
                }];
            return Response.json({
                ok: true,
                result,
            });
        },
        generateResponse: async (_message, onText) => { await onText("<html></html>"); },
        sendMessage: async (_config, userId, text) => sent.push({ userId, text }),
        sendTyping: async () => {},
        rateLimiter: new PublicRequestRateLimiter(),
        now: () => 1000,
    };

    const first = await pollTelegramOnce(config, options);
    const second = await pollTelegramOnce(config, { ...options, offset: first.nextOffset });

    assert.deepEqual(first, { processed: 1, nextOffset: 301 });
    assert.equal(second.nextOffset, 301);
    assert.match(urls[0], /timeout=30/);
    assert.match(urls[1], /offset=301/);
    assert.deepEqual(sent, [
        { userId: "54321", text: "<html></html>" },
    ]);
});

test("Telegram output is split within message limits and only sent to permitted users", async () => {
    const config = { botToken: "123:token", allowedUserIds: new Set(), allowAllUsers: true };
    const sent = [];
    const fetcher = async (_input, options) => {
        sent.push(JSON.parse(options.body));
        return Response.json({ ok: true, result: {} });
    };
    const html = `<html>${"x".repeat(5000)}</html>`;

    await sendTelegramMessage(config, "99999", html, fetcher);

    assert.equal(sent.length, 2);
    assert.ok(sent.every((part) => part.text.length <= 3900));
    assert.equal(sent.map((part) => part.text).join(""), html);
});

test("typing action is sent through Telegram's chat-action API", async () => {
    let request;
    await sendTelegramTyping(
        { botToken: "123:token", allowedUserIds: new Set(), allowAllUsers: true },
        "54321",
        async (url, options) => {
            request = { url: String(url), body: JSON.parse(options.body) };
            return Response.json({ ok: true, result: true });
        },
    );
    assert.match(request.url, /sendChatAction$/);
    assert.deepEqual(request.body, { chat_id: "54321", action: "typing" });
});
