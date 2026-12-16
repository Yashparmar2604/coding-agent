import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { normalizeWhatsAppNumber } from "./config.ts";
import { WhatsAppInbox } from "./inbox.ts";
import {
    createWhatsAppWebhookServer,
    extractWhatsAppTextMessages,
    verifyWhatsAppSignature,
} from "./webhook.ts";

test("normalizes E.164 senders and rejects malformed numbers", () => {
    assert.equal(normalizeWhatsAppNumber("+1 (650) 555-1234"), "16505551234");
    assert.throws(() => normalizeWhatsAppNumber("not-a-number"), /Invalid WhatsApp phone number/);
});

test("verifies webhook signatures against the original request body", () => {
    const body = Buffer.from('{"object":"whatsapp_business_account"}');
    const signature = `sha256=${createHmac("sha256", "secret").update(body).digest("hex")}`;

    assert.equal(verifyWhatsAppSignature(body, signature, "secret"), true);
    assert.equal(verifyWhatsAppSignature(body, signature, "wrong-secret"), false);
    assert.equal(verifyWhatsAppSignature(body, undefined, "secret"), false);
});

test("extracts only bounded plain-text WhatsApp messages", () => {
    const messages = extractWhatsAppTextMessages({
        object: "whatsapp_business_account",
        entry: [{
            changes: [{
                value: {
                    messages: [
                        { id: "text-1", from: "16505551234", type: "text", text: { body: "Build this" }, timestamp: "1760000000" },
                        { id: "image-1", from: "16505551234", type: "image" },
                        { id: "long-1", from: "16505551234", type: "text", text: { body: "x".repeat(4001) } },
                    ],
                },
            }],
        }],
    });

    assert.equal(messages.length, 1);
    assert.equal(messages[0]?.text, "Build this");
});

test("inbox deduplicates messages and persists local processing state", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "patchloom-wa-"));
    try {
        const inbox = new WhatsAppInbox(path.join(directory, "inbox.json"));
        const task = {
            id: "wamid.1",
            from: "16505551234",
            text: "Summarize the project",
            receivedAt: new Date().toISOString(),
        };
        assert.equal(inbox.enqueue(task), true);
        assert.equal(inbox.enqueue(task), false);
        inbox.update(task.id, { status: "reply_pending", response: "Done." });
        assert.equal(inbox.get(task.id).response, "Done.");
        assert.equal(new WhatsAppInbox(path.join(directory, "inbox.json")).get(task.id).status, "reply_pending");
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("webhook challenge and signed inbound messages are authenticated and allowlisted", async () => {
    const directory = mkdtempSync(path.join(tmpdir(), "patchloom-hook-"));
    const inbox = new WhatsAppInbox(path.join(directory, "inbox.json"));
    const config = {
        appSecret: "test-secret",
        verifyToken: "test-verify",
        allowedFrom: new Set(["16505551234"]),
    };
    const server = createWhatsAppWebhookServer(config, inbox);
    try {
        await new Promise((resolve, reject) => {
            server.once("error", reject);
            server.listen(0, "127.0.0.1", resolve);
        });
        const address = server.address();
        assert.ok(address && typeof address !== "string");
        const endpoint = `http://127.0.0.1:${address.port}/webhook`;
        const challenge = await fetch(
            `${endpoint}?hub.mode=subscribe&hub.verify_token=test-verify&hub.challenge=12345`,
        );
        assert.equal(await challenge.text(), "12345");

        const payload = JSON.stringify({
            object: "whatsapp_business_account",
            entry: [{
                changes: [{
                    value: {
                        messages: [
                            { id: "allowed", from: "16505551234", type: "text", text: { body: "hello" } },
                            { id: "blocked", from: "16505559999", type: "text", text: { body: "ignore" } },
                        ],
                    },
                }],
            }],
        });
        const rawBody = Buffer.from(payload);
        const signature = `sha256=${createHmac("sha256", config.appSecret).update(rawBody).digest("hex")}`;
        const received = await fetch(endpoint, {
            method: "POST",
            headers: { "content-type": "application/json", "x-hub-signature-256": signature },
            body: rawBody,
        });
        assert.equal(received.status, 200);
        assert.deepEqual(inbox.list().map((task) => task.id), ["allowed"]);

        const rejected = await fetch(endpoint, {
            method: "POST",
            headers: { "x-hub-signature-256": "sha256=invalid" },
            body: rawBody,
        });
        assert.equal(rejected.status, 401);
    } finally {
        await new Promise((resolve) => server.close(() => resolve()));
        rmSync(directory, { recursive: true, force: true });
    }
});
