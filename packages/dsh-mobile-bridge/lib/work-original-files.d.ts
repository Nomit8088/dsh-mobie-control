import { type DshOriginalFilesReply } from '@dsh-mobile/protocol';
import type { BotDshRequestScope } from './bot-dsh-transport.ts';
import { type DispatchConfigDeps, type DispatchConfigService } from './dispatch-config.ts';
import type { FileService } from './files.ts';
/** No generic file RPC. Check the original authenticated send and its complete, flushed turn before any file I/O. */
export declare function inspectOriginalFiles(scope: BotDshRequestScope, raw: unknown, service: DispatchConfigService, deps: DispatchConfigDeps, files: FileService, authorizeRead: (sessionId: string) => boolean): Promise<DshOriginalFilesReply>;
