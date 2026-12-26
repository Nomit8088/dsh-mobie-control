import type { TaskSessionLike } from "./task-cordis-host.ts";
import type { TaskInputCommandAssociation, TaskInputStagingAuthority, TaskInputStagingStore } from "./task-input-staging.ts";
/** Local diagnostic only. The original command and session must come from trusted stores.
 * A byte match cannot identify an upload receipt, prove reading or authorize release. */
export declare function observeTaskFiles(store: TaskInputStagingStore, authority: TaskInputStagingAuthority, session: TaskSessionLike, original: TaskInputCommandAssociation & {
    scope: string;
    textDigest: string;
    turnId?: string;
}): "unknown" | "associated" | "inbox-match" | "turn-match";
