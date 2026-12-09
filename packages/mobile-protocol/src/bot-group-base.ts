export const BOT_GROUP_MAX_BOTS = 8;
export const BOT_GROUP_MAX_TITLE = 80;

export const isBotGroupId = (value: unknown): value is string =>
  typeof value === "string" && /^grp_[A-Za-z0-9._:-]{1,124}$/.test(value);
