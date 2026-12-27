import { type ConsoleContext } from './platform-console.ts';
import type { TrustStatus } from './trust-authority.ts';
type TrustBanner = {
    kind: 'notice' | 'error';
    message: string;
};
export declare function trustActionBanner(status: TrustStatus, form: Record<string, string>): TrustBanner;
/**
 * Admin-only "签名与信任" page. Shows public identities and schedule only; the
 * actions call the same TrustAuthority methods as the planner timer.
 */
export declare function consoleTrust(context: ConsoleContext, status: TrustStatus, banner?: TrustBanner): string;
/** Overview banner: shown only when the trust health is not green. */
export declare function trustOverviewBanner(status: TrustStatus): string;
export {};
