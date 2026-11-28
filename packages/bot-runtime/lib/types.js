/** Core version and M0/V1 scope types for @dsh-mobile/bot-runtime. */
export const BOT_RUNTIME_VERSION = "0.0.0";
export function botResourceId(botId, accountId) {
    return `${botId}:${accountId}`;
}
export function botMainThreadId(botId, accountId) {
    return `main:${botId}:${accountId}`;
}
