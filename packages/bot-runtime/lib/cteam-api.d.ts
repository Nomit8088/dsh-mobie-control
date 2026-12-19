import { z } from "zod";
import { type BotConnectorApiRequest } from "./rest-api-common.ts";
export declare const cteamActionSchema: z.ZodDiscriminatedUnion<[z.ZodObject<{
    action: z.ZodLiteral<"search_work_items">;
    query: z.ZodString;
    limit: z.ZodOptional<z.ZodNumber>;
}, z.core.$strict>, z.ZodObject<{
    action: z.ZodLiteral<"get_work_item_detail">;
    uuid: z.ZodString;
}, z.core.$strict>, z.ZodObject<{
    action: z.ZodLiteral<"lookup_by_code">;
    code: z.ZodString;
}, z.core.$strict>], "action">;
export type BotCTeamAction = z.infer<typeof cteamActionSchema>;
export declare const cteamToolInputSchema: z.ZodObject<{
    request: z.ZodDiscriminatedUnion<[z.ZodObject<{
        action: z.ZodLiteral<"search_work_items">;
        query: z.ZodString;
        limit: z.ZodOptional<z.ZodNumber>;
    }, z.core.$strict>, z.ZodObject<{
        action: z.ZodLiteral<"get_work_item_detail">;
        uuid: z.ZodString;
    }, z.core.$strict>, z.ZodObject<{
        action: z.ZodLiteral<"lookup_by_code">;
        code: z.ZodString;
    }, z.core.$strict>], "action">;
}, z.core.$strict>;
/** Node-owned mapping of documented read operations. No deployment has an implicit route. */
export declare const cteamOpenApiSchema: z.ZodObject<{
    probeQuery: z.ZodString;
    search: z.ZodObject<{
        method: z.ZodEnum<{
            GET: "GET";
            POST: "POST";
        }>;
        segments: z.ZodArray<z.ZodString>;
        userId: z.ZodEnum<{
            body: "body";
            query: "query";
        }>;
        query: z.ZodObject<{
            in: z.ZodEnum<{
                body: "body";
                query: "query";
            }>;
            name: z.ZodString;
        }, z.core.$strict>;
        limit: z.ZodObject<{
            in: z.ZodEnum<{
                body: "body";
                query: "query";
            }>;
            name: z.ZodString;
        }, z.core.$strict>;
        items: z.ZodArray<z.ZodString>;
        success: z.ZodOptional<z.ZodObject<{
            path: z.ZodArray<z.ZodString>;
            equals: z.ZodUnion<readonly [z.ZodString, z.ZodNumber, z.ZodBoolean]>;
        }, z.core.$strict>>;
    }, z.core.$strict>;
    detail: z.ZodObject<{
        method: z.ZodEnum<{
            GET: "GET";
            POST: "POST";
        }>;
        segments: z.ZodArray<z.ZodUnion<readonly [z.ZodString, z.ZodString]>>;
        userId: z.ZodEnum<{
            body: "body";
            query: "query";
        }>;
        uuid: z.ZodObject<{
            in: z.ZodEnum<{
                path: "path";
                body: "body";
                query: "query";
            }>;
            name: z.ZodString;
        }, z.core.$strict>;
        item: z.ZodArray<z.ZodString>;
        success: z.ZodOptional<z.ZodObject<{
            path: z.ZodArray<z.ZodString>;
            equals: z.ZodUnion<readonly [z.ZodString, z.ZodNumber, z.ZodBoolean]>;
        }, z.core.$strict>>;
    }, z.core.$strict>;
    fields: z.ZodObject<{
        uuid: z.ZodArray<z.ZodString>;
        code: z.ZodArray<z.ZodString>;
        title: z.ZodOptional<z.ZodArray<z.ZodString>>;
        status: z.ZodOptional<z.ZodArray<z.ZodString>>;
        description: z.ZodOptional<z.ZodArray<z.ZodString>>;
    }, z.core.$strict>;
}, z.core.$strict>;
export type BotCTeamOpenApi = z.infer<typeof cteamOpenApiSchema>;
export declare const cteamResultSchema: z.ZodObject<{
    action: z.ZodEnum<{
        search_work_items: "search_work_items";
        get_work_item_detail: "get_work_item_detail";
        lookup_by_code: "lookup_by_code";
    }>;
    items: z.ZodArray<z.ZodObject<{
        uuid: z.ZodString;
        code: z.ZodString;
        title: z.ZodOptional<z.ZodString>;
        status: z.ZodOptional<z.ZodString>;
        excerpt: z.ZodOptional<z.ZodString>;
    }, z.core.$strict>>;
    truncated: z.ZodBoolean;
}, z.core.$strict>;
export type BotCTeamResult = z.infer<typeof cteamResultSchema>;
type Params = {
    request: BotConnectorApiRequest;
    token: string;
    userId: string;
    signal: AbortSignal;
    contract?: BotCTeamOpenApi;
};
export declare function probeCTeamConnection(params: Params): Promise<void>;
export declare function executeCTeamAction(params: Params & {
    action: BotCTeamAction;
}): Promise<BotCTeamResult>;
export {};
