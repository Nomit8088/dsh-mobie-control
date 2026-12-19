import { createAppConnectorTools } from "../capabilities/app-connections.js";
import { createCliConnectorTools } from "../capabilities/cli.js";
import { createMailConnectorTools } from "../capabilities/mail.js";
import { createGoogleConnectionTool } from "../capabilities/search.js";
/** Build only from session-bound grants. Presentation hints never confer access. */
export function createConnectorTools(params) {
    const { scope, ledger, signal, now, google, cli, mail, gate, unattended, actor, connectors, assertAccess } = params;
    if (!scope.permissions.connectors)
        return {};
    const common = { scope, ledger, signal, now };
    const tools = {};
    if (assertAccess && google && (!gate || gate.mounts("google"))) {
        const services = google.services.filter(service => google.isAvailable?.(service) === true);
        if (services.length)
            tools.bot_google_workspace = createGoogleConnectionTool({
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
