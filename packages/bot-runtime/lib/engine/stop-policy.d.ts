export declare const RUN_STOP_UNAVAILABLE = "\u76EE\u524D\u65E0\u6CD5\u53EA\u505C\u6B62\u6307\u5B9A\u7684\u8FD9\u6B21\u8FD0\u884C\u3002\u6211\u6CA1\u6709\u53D1\u9001\u505C\u6B62\u8BF7\u6C42\uFF0C\u4E5F\u6CA1\u6709\u66F4\u6539\u8BA1\u5212\u3002\u8BF7\u56DE\u5230\u5DE5\u4F5C\u53F0\uFF0C\u6253\u5F00\u539F\u7535\u8111\u4E0A\u7684\u4F1A\u8BDD\uFF0C\u6838\u5BF9\u5F53\u524D\u8FD0\u884C\u540E\u518D\u51B3\u5B9A\u3002";
/** Only an explicit session command can authorize cancellation of whichever turn is active at execution. */
export declare function ordinaryStopIntent(text: string, bound?: {
    hostId: string;
    sessionId: string;
}): "session" | "run" | undefined;
/** Keep names and IDs intact while removing the action qualifier the directory would treat as a title. */
export declare function stopTargetText(text: string): string;
