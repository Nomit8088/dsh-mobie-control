import type { BotAppConnections } from "../app-connections.ts";
import { createAppConnectorTools } from "../capabilities/app-connections.ts";
import { createCliConnectorTools } from "../capabilities/cli.ts";
import { createMailConnectorTools } from "../capabilities/mail.ts";
import type { BotToolMap } from "../capabilities/registry.ts";
import { createGoogleConnectionTool } from "../capabilities/search.ts";
import type { SpaceToolGate } from "./space-tools.ts";
import type { BotSendTurnInput } from "./types.ts";

type ConnectorOptions = Pick<BotSendTurnInput, "google" | "cli" | "mail" | "assertAccess"> &
  Omit<Parameters<typeof createGoogleConnectionTool>[0], "google" | "readOnlyOnly"> & {
    readonly actor?: BotSendTurnInput["appConnectorActor"];
    readonly connectors?: BotAppConnections;
    readonly consumeApproval?: Parameters<typeof createAppConnectorTools>[0]["consumeApproval"];
    readonly unattended: boolean;
    readonly gate?: SpaceToolGate;
  };

/** Build only from session-bound grants. Presentation hints never confer access. */
export function createConnectorTools(params: ConnectorOptions): BotToolMap {
  const { scope, ledger, signal, now, google, cli, mail, gate, unattended, actor, connectors, assertAccess } = params;
  if (!scope.permissions.connectors) return {};
  const common = { scope, ledger, signal, now };
  const tools: BotToolMap = {};
  if (assertAccess && google && (!gate || gate.mounts("google"))) {
    const services = google.services.filter(service => google.isAvailable?.(service) === true);
    if (services.length) tools.bot_google_workspace = createGoogleConnectionTool({
      ...common, google: { ...google, services }, options: params.options,
      readOnlyOnly: unattended || gate?.write("google") === false,
    });
  }
  if (assertAccess && cli && !unattended && (!gate || gate.mounts("cli"))) {
    Object.assign(tools, createCliConnectorTools({ ...common, cli }));
  }
  if (assertAccess && mail && (!gate || gate.mounts("mail"))) {
    Object.assign(tools, createMailConnectorTools({ ...common, mail, readOnlyOnly: unattended || gate?.write("mail") === false }));
  }
  if (actor && connectors && actor.accountId === scope.accountId && actor.botId === scope.botId && actor.nodeId === scope.nodeId) {
    Object.assign(tools, createAppConnectorTools({ actor, connectors, unattended, signal, gate, consumeApproval: params.consumeApproval }));
  }
  return tools;
}
