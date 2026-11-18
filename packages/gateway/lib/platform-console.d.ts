import type { CredentialIssue, PlatformAccount, PlatformPrincipal } from './platform-auth.ts';
export declare const CONSOLE_ROUTES: {
    readonly home: "/";
    readonly login: "/login";
    readonly activate: "/activate";
    readonly reset: "/reset";
    readonly logout: "/logout";
    readonly changePassword: "/me/password";
    readonly createAccount: "/admin/users/create";
    readonly account: (accountId: string, action: "reinvite" | "reset") => string;
};
type ConsoleHomeOptions = {
    principal: PlatformPrincipal;
    csrf: string;
    accounts?: readonly PlatformAccount[];
    issue?: CredentialIssue;
    message?: string;
};
type CredentialPage = 'activate' | 'reset' | 'password-reset' | 'local-recovery';
export declare function consoleLogin(csrf: string, message?: string): string;
export declare function consoleCredential(csrf: string, purpose: CredentialPage, message?: string): string;
export declare function consoleHome({ principal, csrf, accounts, issue, message }: ConsoleHomeOptions): string;
export {};
