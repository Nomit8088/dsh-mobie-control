import type { BotAppConnections } from "../app-connections.ts";
import { createAppConnectorTools } from "../capabilities/app-connections.ts";
import { createCliConnectorTools, createFeishuWriteTool, createGitHubWriteTool } from "../capabilities/cli.ts";
import { createMailConnectorTools, createMailWriteTool } from "../capabilities/mail.ts";
import type { BotToolMap } from "../capabilities/registry.ts";
import { createGoogleCalendarWriteTool, createGoogleDriveWriteTool, createGoogleGmailWriteTool } from "../capabilities/google-writes.ts";
import { createGoogleConnectionTool } from "../capabilities/search.ts";
import type { SpaceToolGate } from "./space-tools.ts";
import type { BotSendTurnInput } from "./types.ts";

type ConnectorOptions = Pick<BotSendTurnInput, "google" | "cli" | "mail" | "assertAccess"> &
  Omit<Parameters<typeof createGoogleConnectionTool>[0], "google" | "readOnlyOnly"> & {
    readonly actor?: BotSendTurnInput["appConnectorActor"];
    readonly connectors?: BotAppConnections;
    readonly consumeApproval?: Parameters<typeof createAppConnectorTools>[0]["consumeApproval"];
    readonly unattended: boolean;
    readonly isGroup?: boolean;
    readonly privateApproval?: boolean;
    readonly gate?: SpaceToolGate;
  };

/** Build only from session-bound grants. Presentation hints never confer access. */
export function createConnectorTools(params: ConnectorOptions): BotToolMap {
  const { scope, ledger, signal, now, google, cli, mail, gate, unattended, isGroup, privateApproval, actor, connectors, assertAccess } = params;
  if (!scope.permissions.connectors) return {};
  const common = { scope, ledger, signal, now };
  const tools: BotToolMap = {};
  if (assertAccess && google && (!gate || gate.mounts("google"))) {
    const services = google.services.filter(service => google.isAvailable?.(service) === true);
    if (services.length) tools.bot_google_workspace = createGoogleConnectionTool({
      ...common, google: { ...google, services }, options: params.options,
      readOnlyOnly: true,
    });
    if (!unattended && !isGroup && privateApproval && gate?.write("google") !== false) {
      if (google.calendarWrite && google.calendarWrite.allowedActions.length > 0) {
        const calWriteTool = createGoogleCalendarWriteTool({ ...common, calendarWrite: google.calendarWrite });
        if (calWriteTool) tools.bot_google_calendar_write = calWriteTool;
      }
      if (google.gmailWrite && google.gmailWrite.allowedActions.length > 0) {
        const gmailWriteTool = createGoogleGmailWriteTool({ ...common, gmailWrite: google.gmailWrite });
        if (gmailWriteTool) tools.bot_google_gmail_write = gmailWriteTool;
      }
      if (google.driveWrite && google.driveWrite.allowedActions.length > 0) {
        const driveWriteTool = createGoogleDriveWriteTool({ ...common, driveWrite: google.driveWrite });
        if (driveWriteTool) tools.bot_google_drive_write = driveWriteTool;
      }
    }
  }
  if (assertAccess && cli && !unattended && (!gate || gate.mounts("cli"))) {
    Object.assign(tools, createCliConnectorTools({ ...common, cli }));
    if (!isGroup && privateApproval && gate?.write("cli") !== false) {
      if (cli.githubWrite && cli.githubWrite.allowedActions.length > 0) {
        const ghWrite = createGitHubWriteTool({ ...common, githubWrite: cli.githubWrite });
        if (ghWrite) tools.bot_github_write = ghWrite;
      }
      if (cli.feishuWrite && (cli.feishuWrite.allowedCalendarActions.length > 0 || cli.feishuWrite.allowedImActions.length > 0)) {
        const fsWrite = createFeishuWriteTool({ ...common, feishuWrite: cli.feishuWrite });
        if (fsWrite) tools.bot_feishu_write = fsWrite;
      }
    }
  }
  if (assertAccess && mail && (!gate || gate.mounts("mail"))) {
    Object.assign(tools, createMailConnectorTools({ ...common, mail, readOnlyOnly: true }));
    if (!unattended && !isGroup && privateApproval && mail.mailWrite && mail.mailWrite.allowedActions.length > 0 && gate?.write("mail") !== false) {
      const mailWriteTool = createMailWriteTool({ ...common, mailWrite: mail.mailWrite });
      if (mailWriteTool) tools.bot_mail_write = mailWriteTool;
    }
  }
  if (actor && connectors && actor.accountId === scope.accountId && actor.botId === scope.botId && actor.nodeId === scope.nodeId) {
    Object.assign(tools, createAppConnectorTools({ actor, connectors, unattended, signal, gate, consumeApproval: params.consumeApproval }));
  }
  return tools;
}
