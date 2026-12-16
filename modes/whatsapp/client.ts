import type { WhatsAppConfig } from "./config.ts";
import { normalizeWhatsAppNumber } from "./config.ts";

export async function sendWhatsAppText(
    config: WhatsAppConfig,
    recipient: string,
    text: string,
): Promise<void> {
    const to = normalizeWhatsAppNumber(recipient);
    if (!config.allowedFrom.has(to))
        throw new Error("Refusing to send a WhatsApp reply to a number outside WHATSAPP_ALLOWED_FROM.");

    const body = [...text].slice(0, 3900).join("") + (text.length > 3900 ? "\n[truncated]" : "");
    const response = await fetch(
        `https://graph.facebook.com/${config.graphApiVersion}/${config.phoneNumberId}/messages`,
        {
            method: "POST",
            headers: {
                authorization: `Bearer ${config.accessToken}`,
                "content-type": "application/json",
            },
            body: JSON.stringify({
                messaging_product: "whatsapp",
                recipient_type: "individual",
                to,
                type: "text",
                text: { body },
            }),
            signal: AbortSignal.timeout(15_000),
        },
    );
    if (!response.ok) {
        const details = (await response.text()).slice(0, 1000);
        throw new Error(`WhatsApp send failed with HTTP ${response.status}: ${details}`);
    }
}
