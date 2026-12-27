import type { NotionUpstream } from "./knowledge-notion.ts";
import type { KnowledgeNotionConfig } from "./knowledge-service.ts";
export declare function createNotionUpstream(config: KnowledgeNotionConfig, clientSecret: string, publicOrigin: string, fetcher?: typeof fetch): NotionUpstream;
