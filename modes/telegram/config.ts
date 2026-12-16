export interface TelegramConfig {
    botToken: string;
    allowedUserIds: Set<string>;
    allowAllUsers: boolean;
}

export function getTelegramConfig(
    env: NodeJS.ProcessEnv = process.env,
): TelegramConfig {
    const botToken = env.TELEGRAM_BOT_TOKEN?.trim();
    if (!botToken) throw new Error("TELEGRAM_BOT_TOKEN is required for Telegram integration.");

    const allowed = env.TELEGRAM_ALLOWED_USER_IDS?.trim() ?? "";
    const allowAllUsers = allowed === "*";
    const userIds = allowed && !allowAllUsers
        ? allowed.split(",").map((id) => id.trim())
        : [];
    if (userIds.some((id) => !/^\d{1,20}$/.test(id) || /^0+$/.test(id)))
        throw new Error("TELEGRAM_ALLOWED_USER_IDS must be *, blank, or comma-separated numeric Telegram user IDs.");

    return { botToken, allowedUserIds: new Set(userIds), allowAllUsers };
}
