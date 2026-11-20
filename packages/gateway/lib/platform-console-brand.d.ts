import type { IncomingMessage, ServerResponse } from 'node:http';
export declare const CONSOLE_WHALE_MAID_PATH = "/assets/cetus-whale-maid.svg";
export declare function handleConsoleBrandAsset(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean>;
