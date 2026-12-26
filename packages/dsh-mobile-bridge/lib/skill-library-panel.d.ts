interface FetchRegistry {
    register(route: {
        path: string;
        methods: ['POST'];
        requestBody: 'buffered';
        fetch: (req: Request) => Promise<Response>;
    }): () => Promise<void>;
}
/** Owner-only, read-only health view for the DSH Web settings page. Never exposes paths, tokens, or file contents. */
export declare function registerSkillLibraryPanel(registry: FetchRegistry, readStatus: () => unknown): () => Promise<void>;
export {};
