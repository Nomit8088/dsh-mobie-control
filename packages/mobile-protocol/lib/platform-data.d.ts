/** Snapshot hostile input exactly once through own data descriptors. No property Get or JSON hooks. */
export declare function platformDataSnapshot(value: unknown): unknown;
/** Validation and result refer to the very same fresh snapshot. */
export declare function platformParseData<T>(value: unknown, check: (value: unknown) => boolean): T | null;
