import type { IncomingMessage, ServerResponse } from 'node:http';
import type { PlatformStore } from './platform-store.ts';
import type { PlatformUpgradeLedger } from './platform-upgrade-ledger.ts';
export declare function handleUpgradeAgent(store: PlatformStore, ledger: PlatformUpgradeLedger, req: IncomingMessage, res: ServerResponse, path: string): Promise<void>;
