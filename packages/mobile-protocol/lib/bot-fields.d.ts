/** Leaf validators shared by the Bot contracts and their optional extensions. */
export declare const isSha256Hex: (v: unknown) => boolean;
export declare const isBotReviewerKey: (v: unknown) => v is string;
export declare const isBotReviewReference: (v: unknown) => v is string;
export declare const isModelId: (v: unknown) => boolean;
