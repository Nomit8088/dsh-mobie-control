/** Business endpoints belong to the private tailnet; network membership grants no business authority. */
export declare function isTailnetHost(value: string): boolean;
export declare function assertTailnetEndpoint(value: string): URL;
