import { createAppConnectorTools } from "../capabilities/app-connections.js";
import { createCliConnectorTools, createFeishuWriteTool, createGitHubWriteTool } from "../capabilities/cli.js";
import { createMailConnectorTools, createMailWriteTool } from "../capabilities/mail.js";
import { createGoogleCalendarWriteTool, createGoogleDriveWriteTool, createGoogleGmailWriteTool } from "../capabilities/google-writes.js";
import { createGoogleConnectionTool } from "../capabilities/search.js";
/** Build only from session-bound grants. Presentation hints never confer access. */
export function createConnectorTools(params) {
    const { scope, ledger, signal, now, google, cli, mail, gate, unattended, isGroup, privateApproval, actor, connectors, assertAccess } = params;
    if (!scope.permissions.connectors)
        return {};
    const common = { scope, ledger, signal, now };
    const tools = {};
    if (assertAccess && google && (!gate || gate.mounts("google"))) {
        const services = google.services.filter(service => google.isAvailable?.(service) === true);
        if (services.length)
            tools.bot_google_workspace = createGoogleConnectionTool({
                ...common, google: { ...google, services }, options: params.options,
                readOnlyOnly: true,
            });
        if (!unattended && !isGroup && privateApproval && gate?.write("google") !== false) {
            if (google.calendarWrite && google.calendarWrite.allowedActions.length > 0) {
                const calWriteTool = createGoogleCalendarWriteTool({ ...common, calendarWrite: google.calendarWrite });
                if (calWriteTool)
                    tools.bot_google_calendar_write = calWriteTool;
            }
            if (google.gmailWrite && google.gmailWrite.allowedActions.length > 0) {
                const gmailWriteTool = createGoogleGmailWriteTool({ ...common, gmailWrite: google.gmailWrite });
                if (gmailWriteTool)
                    tools.bot_google_gmail_write = gmailWriteTool;
            }
            if (google.driveWrite && google.driveWrite.allowedActions.length > 0) {
                const driveWriteTool = createGoogleDriveWriteTool({ ...common, driveWrite: google.driveWrite });
                if (driveWriteTool)
                    tools.bot_google_drive_write = driveWriteTool;
            }
        }
    }
    if (assertAccess && cli && !unattended && (!gate || gate.mounts("cli"))) {
        Object.assign(tools, createCliConnectorTools({ ...common, cli }));
        if (!isGroup && privateApproval && gate?.write("cli") !== false) {
            if (cli.githubWrite && cli.githubWrite.allowedActions.length > 0) {
                const ghWrite = createGitHubWriteTool({ ...common, githubWrite: cli.githubWrite });
                if (ghWrite)
                    tools.bot_github_write = ghWrite;
            }
            if (cli.feishuWrite && (cli.feishuWrite.allowedCalendarActions.length > 0 || cli.feishuWrite.allowedImActions.length > 0)) {
                const fsWrite = createFeishuWriteTool({ ...common, feishuWrite: cli.feishuWrite });
                if (fsWrite)
                    tools.bot_feishu_write = fsWrite;
            }
        }
    }
    if (assertAccess && mail && (!gate || gate.mounts("mail"))) {
        Object.assign(tools, createMailConnectorTools({ ...common, mail, readOnlyOnly: true }));
        if (!unattended && !isGroup && privateApproval && mail.mailWrite && mail.mailWrite.allowedActions.length > 0 && gate?.write("mail") !== false) {
            const mailWriteTool = createMailWriteTool({ ...common, mailWrite: mail.mailWrite });
            if (mailWriteTool)
                tools.bot_mail_write = mailWriteTool;
        }
    }
    if (actor && connectors && actor.accountId === scope.accountId && actor.botId === scope.botId && actor.nodeId === scope.nodeId) {
        Object.assign(tools, createAppConnectorTools({ actor, connectors, unattended, signal, gate, consumeApproval: params.consumeApproval }));
    }
    return tools;
}
