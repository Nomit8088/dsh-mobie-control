import { type PersonalNode } from './personal-node.ts';
type Ask = (prompt: string) => Promise<string>;
type Say = (text: string) => void;
export declare function personalArgs(args: string[]): string;
/** Collect only a reference to the secret. Never prompt for or echo the actual credential. */
export declare function configureBot(node: PersonalNode, ask: Ask, say: Say): Promise<boolean>;
export declare function terminalCode(text: string, columns: number, rows: number): string;
export {};
