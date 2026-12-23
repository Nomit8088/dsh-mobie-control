// Expo inlines public variables at build time. Missing or malformed flags keep the legacy screen.
export const PRIVATE_CHAT_V2 = process.env.EXPO_PUBLIC_CETUS_PRIVATE_CHAT_V2 === "1";
export const REPLY_ACTIONS = PRIVATE_CHAT_V2 && process.env.EXPO_PUBLIC_CETUS_REPLY_ACTIONS === "1";
export const DISPATCH_CONFIG = PRIVATE_CHAT_V2 && REPLY_ACTIONS && process.env.EXPO_PUBLIC_CETUS_DISPATCH_CONFIG === "1";
