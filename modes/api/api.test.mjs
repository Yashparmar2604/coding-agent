import assert from "node:assert/strict";
import test from "node:test";
import { askHostedApi } from "./client.ts";
import { createPublicApiServer } from "./server.ts";
import { PublicRequestRateLimiter } from "../telegram/poller.ts";

async function withServer(server, run) {
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    try {
        await run(`http://127.0.0.1:${address.port}`);
    } finally {
        await new Promise((resolve) => server.close(() => resolve()));
    }
}

test("public API serves health checks and generated answers", async () => {
    const prompts = [];
    const server = createPublicApiServer({
        generateAnswer: async (prompt) => {
            prompts.push(prompt);
            return "```html\n<h1>Hello</h1>\n```";
        },
    });

    await withServer(server, async (baseUrl) => {
        const health = await fetch(`${baseUrl}/health`);
        assert.deepEqual(await health.json(), { ok: true });

        const answer = await fetch(`${baseUrl}/v1/answer`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ prompt: "Generate HTML" }),
        });
        assert.equal(answer.status, 200);
        assert.deepEqual(await answer.json(), { answer: "```html\n<h1>Hello</h1>\n```" });
        assert.deepEqual(prompts, ["Generate HTML"]);
    });
});

test("public API returns bounded agent tool calls from the hosted model", async () => {
    let received;
    let receivedMode;
    const server = createPublicApiServer({
        generateAgentTurn: async (messages, mode) => {
            received = messages;
            receivedMode = mode;
            return {
                content: "",
                toolCalls: [{
                    id: "call_1",
                    type: "function",
                    function: {
                        name: "read_file",
                        arguments: JSON.stringify({ path: "README.md" }),
                    },
                }],
            };
        },
    });

    await withServer(server, async (baseUrl) => {
        const response = await fetch(`${baseUrl}/v1/agent/turn`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
                mode: "plan",
                messages: [{ role: "user", content: "Inspect this project." }],
            }),
        });
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), {
            content: "",
            toolCalls: [{
                id: "call_1",
                type: "function",
                function: {
                    name: "read_file",
                    arguments: JSON.stringify({ path: "README.md" }),
                },
            }],
        });
        assert.deepEqual(received, [{ role: "user", content: "Inspect this project." }]);
        assert.equal(receivedMode, "plan");
    });
});

test("public API rejects invalid modes and write tools in Plan mode", async () => {
    let generated = false;
    const server = createPublicApiServer({
        generateAgentTurn: async () => {
            generated = true;
            return { content: "", toolCalls: [] };
        },
    });

    await withServer(server, async (baseUrl) => {
        const request = (body) => fetch(`${baseUrl}/v1/agent/turn`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
        });
        const invalidMode = await request({
            mode: "execute",
            messages: [{ role: "user", content: "Make changes." }],
        });
        assert.equal(invalidMode.status, 400);

        const writeTool = await request({
            mode: "plan",
            messages: [{
                role: "assistant",
                content: null,
                tool_calls: [{
                    id: "call_1",
                    type: "function",
                    function: { name: "write_file", arguments: "{}" },
                }],
            }],
        });
        assert.equal(writeTool.status, 400);
        assert.equal(generated, false);
    });
});

test("public API enforces a per-client request limit", async () => {
    let generated = 0;
    const server = createPublicApiServer({
        rateLimiter: new PublicRequestRateLimiter(),
        generateAnswer: async () => {
            generated++;
            return "answer";
        },
    });

    await withServer(server, async (baseUrl) => {
        let spoofedAddress = 1;
        const request = () => fetch(`${baseUrl}/v1/answer`, {
            method: "POST",
            headers: {
                "content-type": "application/json",
                "x-forwarded-for": `198.51.100.${spoofedAddress++}, 203.0.113.8`,
            },
            body: JSON.stringify({ prompt: "Hello" }),
        });
        const responses = [];
        for (let index = 0; index < 4; index++) responses.push(await request());
        assert.deepEqual(responses.map((response) => response.status), [200, 200, 200, 429]);
        assert.equal(generated, 3);
    });
});

test("hosted CLI client posts prompts to the configured endpoint", async () => {
    let request;
    const answer = await askHostedApi(
        "Generate an HTML page",
        "https://patchloom.example",
        async (url, options) => {
            request = { url: String(url), body: JSON.parse(options.body) };
            return Response.json({ answer: "<html></html>" });
        },
    );
    assert.equal(answer, "<html></html>");
    assert.equal(request.url, "https://patchloom.example/v1/answer");
    assert.deepEqual(request.body, { prompt: "Generate an HTML page" });
});
