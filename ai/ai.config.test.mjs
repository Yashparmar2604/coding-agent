import assert from "node:assert/strict";
import test from "node:test";
import { getAgentModal } from "./ai.config.ts";

test("reports a missing OpenRouter API key before provider use", () => {
    const previousKey = process.env.OPENROUTER_API_KEY;
    const previousModel = process.env.OPENROUTER_DEFAULT_MODEL;
    process.env.OPENROUTER_API_KEY = "";
    process.env.OPENROUTER_DEFAULT_MODEL = "openai/gpt-4o-mini";
    try {
        assert.throws(() => getAgentModal(), /OPENROUTER_API_KEY is required/);
    } finally {
        if (previousKey === undefined) delete process.env.OPENROUTER_API_KEY;
        else process.env.OPENROUTER_API_KEY = previousKey;
        if (previousModel === undefined) delete process.env.OPENROUTER_DEFAULT_MODEL;
        else process.env.OPENROUTER_DEFAULT_MODEL = previousModel;
    }
});

test("reports a missing OpenRouter model", () => {
    const previousKey = process.env.OPENROUTER_API_KEY;
    const previousModel = process.env.OPENROUTER_DEFAULT_MODEL;
    process.env.OPENROUTER_API_KEY = "test-key";
    process.env.OPENROUTER_DEFAULT_MODEL = "";
    try {
        assert.throws(() => getAgentModal(), /OPENROUTER_DEFAULT_MODEL is required/);
    } finally {
        if (previousKey === undefined) delete process.env.OPENROUTER_API_KEY;
        else process.env.OPENROUTER_API_KEY = previousKey;
        if (previousModel === undefined) delete process.env.OPENROUTER_DEFAULT_MODEL;
        else process.env.OPENROUTER_DEFAULT_MODEL = previousModel;
    }
});
