import { z } from "zod";
export declare const identity: z.ZodObject<{
    key: z.ZodString & z.ZodType<string, string, z.core.$ZodTypeInternals<string, string>>;
    version: z.ZodString & z.ZodType<string, string, z.core.$ZodTypeInternals<string, string>>;
    model: z.ZodString;
    sha256: z.ZodString;
}, z.core.$strict>;
declare const model: z.ZodObject<{
    key: z.ZodString & z.ZodType<string, string, z.core.$ZodTypeInternals<string, string>>;
    version: z.ZodString & z.ZodType<string, string, z.core.$ZodTypeInternals<string, string>>;
    model: z.ZodString;
    sha256: z.ZodString;
    name: z.ZodString & z.ZodType<string, string, z.core.$ZodTypeInternals<string, string>>;
}, z.core.$strict>;
declare const config: z.ZodObject<{
    schemaVersion: z.ZodLiteral<1>;
    nodeId: z.ZodString & z.ZodType<string, string, z.core.$ZodTypeInternals<string, string>>;
    engine: z.ZodEnum<{
        ollama: "ollama";
        "llama.cpp": "llama.cpp";
    }>;
    target: z.ZodEnum<{
        host: "host";
        loopback: "loopback";
    }>;
    port: z.ZodInt;
    models: z.ZodArray<z.ZodObject<{
        key: z.ZodString & z.ZodType<string, string, z.core.$ZodTypeInternals<string, string>>;
        version: z.ZodString & z.ZodType<string, string, z.core.$ZodTypeInternals<string, string>>;
        model: z.ZodString;
        sha256: z.ZodString;
        name: z.ZodString & z.ZodType<string, string, z.core.$ZodTypeInternals<string, string>>;
    }, z.core.$strict>>;
}, z.core.$strict>;
export type ReviewModel = z.infer<typeof model>;
export type ReviewConfig = z.infer<typeof config> & {
    token: Buffer;
    digest: string;
};
export declare function parseJson(text: string): unknown;
export declare function readConfig(path: string, nodeId: string): ReviewConfig | "absent" | "invalid_config";
export {};
