const MAX_PROMPT_LENGTH = 4000;

export async function askHostedApi(
    prompt: string,
    apiUrl = process.env.PATCHLOOM_API_URL?.trim(),
    fetcher: typeof fetch = fetch,
): Promise<string> {
    if (!apiUrl) throw new Error("PATCHLOOM_API_URL is required to use the hosted answer service.");
    if (!prompt.trim()) throw new Error("Prompt cannot be empty.");
    if (prompt.length > MAX_PROMPT_LENGTH)
        throw new Error(`Prompt must be no more than ${MAX_PROMPT_LENGTH} characters.`);

    let endpoint: URL;
    try {
        endpoint = new URL("/v1/answer", apiUrl);
    } catch {
        throw new Error("PATCHLOOM_API_URL must be a valid service URL.");
    }
    if (endpoint.protocol !== "https:" && endpoint.hostname !== "localhost" && endpoint.hostname !== "127.0.0.1")
        throw new Error("PATCHLOOM_API_URL must use HTTPS except for localhost testing.");

    const response = await fetcher(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ prompt }),
        signal: AbortSignal.timeout(180_000),
    });

    let payload: unknown;
    try {
        payload = await response.json();
    } catch {
        throw new Error(`Hosted answer service returned invalid JSON (HTTP ${response.status}).`);
    }
    const result = typeof payload === "object" && payload !== null
        ? payload as Record<string, unknown>
        : undefined;
    if (!response.ok) {
        const detail = typeof result?.error === "string" ? `: ${result.error}` : "";
        throw new Error(`Hosted answer request failed with HTTP ${response.status}${detail}`);
    }
    if (typeof result?.answer !== "string" || !result.answer.trim())
        throw new Error("Hosted answer service returned no answer.");
    return result.answer;
}
