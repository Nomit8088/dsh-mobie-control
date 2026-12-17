import { type PersonalRequest, type PersonalView } from '@dsh-mobile/protocol';
type Command = {
    id: string;
    request: PersonalRequest;
};
export declare function exchangePanel(scope: string, bot: string, session: string, value?: PersonalView, ack?: string): Command | undefined;
interface FetchRegistry {
    register(route: {
        path: string;
        methods: ['POST'];
        requestBody: 'buffered';
        fetch: (req: Request) => Promise<Response>;
    }): () => Promise<void>;
}
export declare function registerPanel(registry: FetchRegistry, scope: string, bot: string, authorized: () => boolean): () => Promise<void>;
export {};
