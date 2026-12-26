/** Leaf validators shared by the Bot contracts and their optional extensions. */
export const isSha256Hex = (v: unknown): boolean => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
export const isBotReviewerKey = (v: unknown): v is string => typeof v === "string" && /^lr_[0-9a-f]{32}$/.test(v);
export const isBotReviewReference = (v: unknown): v is string => typeof v === "string" && /^local-review\/lr_[0-9a-f]{32}$/.test(v);
// Reserve both the audit namespace and bare keys, including provider-prefixed aliases.
export const isModelId = (v: unknown): boolean =>
  typeof v === "string" && v.length > 0 && v.length <= 160 && !/[\p{Cc}\p{Cs}\s]/u.test(v)
  && !/(?:^|\/)(?:local-review(?:\/|$)|lr_[0-9a-f]{32}(?:$|[/:]))/i.test(v);
