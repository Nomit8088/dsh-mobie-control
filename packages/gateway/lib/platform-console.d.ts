import type { CredentialIssue, PlatformAccount, PlatformPrincipal } from './platform-auth.ts';
export declare const CONSOLE_ROUTES: {
    readonly home: "/";
    readonly login: "/login";
    readonly activate: "/activate";
    readonly reset: "/reset";
    readonly logout: "/logout";
    readonly overview: "/console";
    readonly relationships: "/console/relationships";
    readonly users: "/console/users";
    readonly devices: "/console/devices";
    readonly instances: "/console/instances";
    readonly bots: "/console/bots";
    readonly nas: "/console/nas";
    readonly operations: "/console/operations";
    readonly audit: "/console/audit";
    readonly me: "/me";
    readonly releases: "/console/releases";
    readonly versions: "/console/versions";
    readonly myVersions: "/me/versions";
    readonly myWebhooks: "/me/webhooks";
    readonly control: "/admin/control";
    readonly changeProfile: "/me/profile";
    readonly changePassword: "/me/password";
    readonly createAccount: "/admin/users/create";
    readonly trust: "/console/trust";
    readonly trustAction: "/admin/trust";
    readonly account: (accountId: string, action: "reinvite" | "reset") => string;
};
export type ConsoleContext = {
    principal: PlatformPrincipal;
    csrf: string;
};
type CredentialPage = 'activate' | 'reset' | 'password-reset' | 'local-recovery';
export declare function escape(value: string | number): string;
declare const icons: {
    readonly relationships: "<circle cx=\"6\" cy=\"12\" r=\"2.5\"/><circle cx=\"18\" cy=\"6\" r=\"2.5\"/><circle cx=\"18\" cy=\"18\" r=\"2.5\"/><path d=\"M8.3 11 15.7 7.1M8.3 13 15.7 16.9\"/>";
    readonly overview: "<rect x=\"3\" y=\"3\" width=\"7\" height=\"7\" rx=\"1.3\"/><rect x=\"14\" y=\"3\" width=\"7\" height=\"7\" rx=\"1.3\"/><rect x=\"3\" y=\"14\" width=\"7\" height=\"7\" rx=\"1.3\"/><rect x=\"14\" y=\"14\" width=\"7\" height=\"7\" rx=\"1.3\"/>";
    readonly users: "<circle cx=\"10\" cy=\"8\" r=\"3\"/><path d=\"M4 20v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2M17 5a3 3 0 0 1 0 6m2 3a4 4 0 0 1 2 4v2\"/>";
    readonly computer: "<rect x=\"3\" y=\"4\" width=\"18\" height=\"12\" rx=\"2\"/><path d=\"M12 16v4m-4 0h8\"/>";
    readonly phone: "<rect x=\"7\" y=\"2.5\" width=\"10\" height=\"19\" rx=\"2\"/><path d=\"M11 18h2\"/>";
    readonly instances: "<rect x=\"3\" y=\"4\" width=\"18\" height=\"7\" rx=\"2\"/><rect x=\"3\" y=\"14\" width=\"18\" height=\"7\" rx=\"2\"/><path d=\"M7 7.5h.01M7 17.5h.01m4-10h6m-6 10h6\"/>";
    readonly bot: "<rect x=\"4\" y=\"7\" width=\"16\" height=\"12\" rx=\"3\"/><path d=\"M12 3v4M9 12h.01M15 12h.01M9 16h6\"/>";
    readonly nas: "<ellipse cx=\"12\" cy=\"5.5\" rx=\"8\" ry=\"2.8\"/><path d=\"M4 5.5v13c0 1.55 3.58 2.8 8 2.8s8-1.25 8-2.8v-13M4 12c0 1.55 3.58 2.8 8 2.8s8-1.25 8-2.8\"/>";
    readonly releases: "<path d=\"m3 7 9-4 9 4v10l-9 4-9-4Zm0 0 9 4 9-4m-9 4v10M7.5 5l9 4\"/>";
    readonly operations: "<rect x=\"5\" y=\"4\" width=\"14\" height=\"17\" rx=\"2\"/><path d=\"M9 4V2m6 2V2m-6 8h6m-6 4h6m-6 4h4\"/>";
    readonly edit: "<path d=\"m14.5 5.5 4 4M4 20l4.5-1 12-12a2.8 2.8 0 0 0-4-4l-12 12L4 20Z\"/>";
    readonly arrow: "<path d=\"M4 12h15m-6-6 6 6-6 6\"/>";
    readonly search: "<circle cx=\"10.5\" cy=\"10.5\" r=\"5.5\"/><path d=\"m15 15 4 4\"/>";
    readonly bell: "<path d=\"M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9\"/><path d=\"M13.73 21a2 2 0 0 1-3.46 0\"/>";
    readonly menu: "<path d=\"M4 7h16M4 12h16M4 17h16\"/>";
    readonly key: "<circle cx=\"8\" cy=\"15\" r=\"4\"/><path d=\"m10.8 12.2 8.7-8.7M16 7l2.5 2.5M14 9l2 2\"/>";
    readonly copy: "<rect x=\"9\" y=\"9\" width=\"11\" height=\"11\" rx=\"2\"/><path d=\"M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1\"/>";
    readonly check: "<path d=\"M5 12.5 9.5 17 19 7.5\"/>";
};
export declare function icon(name: keyof typeof icons): string;
export declare function mascot(className: string, size: number): string;
export declare function copyButton(value: string, label?: string, text?: string): string;
export declare function page(title: string, content: string, context?: ConsoleContext, current?: string, script?: string, headingActions?: string): string;
export declare function consoleTable(title: string, headings: string[], records: string[][], empty?: string, filterLabel?: string): string;
export declare function notice(message?: string): string;
export declare function renameAction(path: string, name: string): string;
export declare function form(action: string, csrf: string, fields: string, submit: string, options?: {
    idempotent?: boolean;
    buttonClass?: string;
}): string;
export declare function consoleLogin(csrf: string, message?: string): string;
export declare function consoleCredential(csrf: string, purpose: CredentialPage, message?: string): string;
export declare function hidden(name: string, value: string | number): string;
export declare function operationForm(csrf: string, type: string, target: string, revision: number, fields: string, submit: string, options?: {
    returnTo?: string;
    buttonClass?: string;
}): string;
export declare function time(value: number | null, missing?: string, compact?: boolean): string;
export declare function rows(fields: [string, string][]): string;
export declare const code: (value: string | number) => string;
export declare const accountLabel: (account: PlatformAccount) => string;
export declare function issuedCredential(issue: CredentialIssue, showAccountLink?: boolean): string;
export interface AccountTabContent {
    readonly phonesHtml: string;
    readonly phoneCount: number;
    readonly pendingPhoneCount: number;
    readonly hostsHtml: string;
    readonly hostCount: number;
    readonly botsHtml: string;
    readonly botCount: number;
    readonly resourcesHtml: string;
    readonly receiptBanner?: string;
    readonly issue?: CredentialIssue;
}
export declare function consoleAccount(context: ConsoleContext, account: PlatformAccount, tabs: AccountTabContent): string;
export interface AccountDirectoryStats {
    readonly phones: number;
    readonly hosts: number;
    readonly bots: number;
}
export declare function consoleUsers(context: ConsoleContext, accounts: readonly PlatformAccount[], issue?: CredentialIssue, statsByAccount?: ReadonlyMap<string, AccountDirectoryStats>): string;
export declare function consolePersonal(context: ConsoleContext, details: string, profileError?: string): string;
export {};
