export interface WhatsAppConfig {
    accessToken: string;
    phoneNumberId: string;
    appSecret: string;
    verifyToken: string;
    allowedFrom: Set<string>;
    graphApiVersion: string;
    port: number;
}

export function normalizeWhatsAppNumber(value: string): string {
    const number = value.replace(/[\s()+-]/g, "");
    if (!/^\d{7,15}$/.test(number))
        throw new Error(`Invalid WhatsApp phone number: ${value}`);
    return number;
}

function requiredEnv(name: string): string {
    const value = process.env[name]?.trim();
    if (!value) throw new Error(`${name} is required for WhatsApp integration.`);
    return value;
}

export function getWhatsAppConfig(): WhatsAppConfig {
    const allowedFrom = requiredEnv("WHATSAPP_ALLOWED_FROM")
        .split(",")
        .map((number) => normalizeWhatsAppNumber(number.trim()));
    if (!allowedFrom.length) throw new Error("WHATSAPP_ALLOWED_FROM must contain at least one phone number.");

    const phoneNumberId = requiredEnv("WHATSAPP_PHONE_NUMBER_ID");
    if (!/^\d+$/.test(phoneNumberId))
        throw new Error("WHATSAPP_PHONE_NUMBER_ID must contain only digits.");

    const graphApiVersion = process.env.WHATSAPP_GRAPH_API_VERSION?.trim() || "v27.0";
    if (!/^v\d+\.\d+$/.test(graphApiVersion))
        throw new Error("WHATSAPP_GRAPH_API_VERSION must look like v27.0.");

    const portText = process.env.WHATSAPP_WEBHOOK_PORT?.trim() || "8787";
    const port = Number(portText);
    if (!Number.isInteger(port) || port < 1 || port > 65535)
        throw new Error("WHATSAPP_WEBHOOK_PORT must be an integer from 1 to 65535.");

    return {
        accessToken: requiredEnv("WHATSAPP_ACCESS_TOKEN"),
        phoneNumberId,
        appSecret: requiredEnv("WHATSAPP_APP_SECRET"),
        verifyToken: requiredEnv("WHATSAPP_VERIFY_TOKEN"),
        allowedFrom: new Set(allowedFrom),
        graphApiVersion,
        port,
    };
}
