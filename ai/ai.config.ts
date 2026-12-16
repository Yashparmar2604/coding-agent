import { createOpenRouter } from "@openrouter/ai-sdk-provider"

export function getAgentModal() {
    const apiKey = process.env.OPENROUTER_API_KEY?.trim();
    const modelId = process.env.OPENROUTER_DEFAULT_MODEL?.trim();

    if (!apiKey) {
        throw new Error(
            "OPENROUTER_API_KEY is required. Set it in the environment or in .env; run `cli-agent doctor` for setup guidance.",
        );
    }
    if (!modelId) {
        throw new Error(
            "OPENROUTER_DEFAULT_MODEL is required (for example, openai/gpt-4o-mini).",
        );
    }

    const provider = createOpenRouter({ apiKey });
    return provider(modelId);
}
