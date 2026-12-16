import { KnowledgeNotion, type NotionUpstream } from "./knowledge-notion.ts";
import { type KnowledgeSession } from "./knowledge-scope.ts";
/** Isolated owner session. The management handle never enters the model's tool set. */
export declare function personalKnowledge(current: KnowledgeSession, libraryId: string, upstream: NotionUpstream): {
    connection: KnowledgeNotion;
    tools(): {
        knowledge_search?: undefined;
        knowledge_read?: undefined;
    } | {
        knowledge_search: (query: string) => Promise<{
            id: string;
            title: string;
        }[]>;
        knowledge_read: (id: string) => Promise<{
            text: string;
            id: string;
            title: string;
        }>;
    };
};
