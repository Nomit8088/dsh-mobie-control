import { type SkillRequestMap } from '@dsh-mobile/protocol';
import { PlatformSkillLifecycle } from './platform-skill-lifecycle.ts';
import { type Subject } from './platform-skills.ts';
type Transact = <T>(fn: (who: Subject, now: number) => T) => T;
/**
 * Library mode skill kinds. Executors live in the manifest, so changing them rebuilds the current artifact with a new
 * `manifest.yaml` and publishes it as a signed release. Bots are node targets: for a DSH-only skill they only record that
 * the Bot may start it on a computer. Changing bots alone never creates a version.
 */
export declare class PlatformSkillKind extends PlatformSkillLifecycle {
    private kindFacts;
    /** Reads the current artifact outside any transaction. Builds, and when `save` stores, the rewritten bundle. */
    private kindBuild;
    private kindDiff;
    private kindApply;
    private send;
    /** Preview (`action: 'kind'`) or commit of a kind change. Same two-transaction shape as other confirmed changes. */
    protected kindChange(transact: Transact, method: 'preview' | 'kind', input: SkillRequestMap['preview'] | SkillRequestMap['kind']): Promise<{}>;
}
export {};
