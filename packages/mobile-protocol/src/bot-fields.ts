/** Leaf validators shared by the Bot contracts and their optional extensions. */
export const isSha256Hex = (v: unknown): boolean => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
export const isModelId = (v: unknown): boolean =>
  typeof v === "string" && v.length > 0 && v.length <= 160 && !/[\p{Cc}\p{Cs}\s]/u.test(v);
