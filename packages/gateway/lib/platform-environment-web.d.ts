import type { ServerResponse } from 'node:http';
import { type ConsoleContext } from './platform-console.ts';
export declare const environmentPage = "/me/environments";
export declare function renderEnvironmentPage(res: ServerResponse, context: ConsoleContext): void;
