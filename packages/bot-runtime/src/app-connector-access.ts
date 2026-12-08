import { BotError, type BotAccountPermissions, type BotAuthEpoch } from "@dsh-mobile/protocol";
import type { BotAppConnector } from "./app-connection-store.ts";
import type { BotAdmissionController, BotAuthenticatedSession } from "./admission.ts";
import type { BotConnectorActor } from "./google-connections.ts";

export interface AppConnectorAccess extends BotConnectorActor {
  readonly permissions: () => BotAccountPermissions;
  readonly negotiated?: readonly BotAppConnector[];
}

export function appConnectorAccessForSession(admission: BotAdmissionController, session: BotAuthenticatedSession): AppConnectorAccess {
  return {
    nodeId: session.nodeId, botId: session.botId, accountId: session.accountId, authEpoch: session.authEpoch,
    negotiated: (["gitlab", "cteam", "obsidian"] as const).filter(kind => session.context[`${kind}Connection`] === true),
    permissions: () => {
      const access = admission.checkRuntimeAccess(session);
      if (!access.allowed) throw new BotError(access.code);
      const live = admission.getAccountPolicy(access.policy, session.accountId);
      if (!live || live.status !== "enabled") throw new BotError("permission/denied");
      return intersectConnectorPermissions(live.permissions, session.scope.permissions);
    },
  };
}

export function appConnectorAccessForSchedule(admission: BotAdmissionController, nodeId: string, botId: string, accountId: string): AppConnectorAccess | undefined {
  const getCurrent = () => {
    const access = admission.checkScheduleAccess(botId, accountId);
    if (!access.allowed || !access.accountPolicy.permissions.connectors) throw new BotError("permission/denied");
    const accounts = new Set(access.policy.subjectEpochs.filter(subject => subject.accountId === accountId && subject.accountStatus === "active")
      .map(subject => subject.authEpoch.account));
    const account = accounts.size === 1 ? [...accounts][0] : undefined;
    const grant = access.policy.grants.find(item => item.botId === botId && item.accountId === accountId);
    if (account === undefined || !grant) throw new BotError("connector/not-connected");
    return { permissions: access.accountPolicy.permissions, authEpoch: { account, node: access.policy.nodeEpoch, botGrant: grant.grantEpoch } };
  };
  let initial: ReturnType<typeof getCurrent>;
  try {
    initial = getCurrent();
  } catch {
    return undefined;
  }
  return {
    nodeId, botId, accountId, authEpoch: initial.authEpoch,
    permissions: () => {
      const { permissions, authEpoch } = getCurrent();
      const keys = ["account", "node", "botGrant"] as const satisfies readonly (keyof BotAuthEpoch)[];
      if (keys.some(key => authEpoch[key] !== initial.authEpoch[key])) throw new BotError("permission/denied");
      return intersectConnectorPermissions(permissions, initial.permissions);
    },
  };
}

function intersectConnectorPermissions(live: BotAccountPermissions, initial: BotAccountPermissions): BotAccountPermissions {
  return {
    ...live,
    connectors: live.connectors && initial.connectors,
    enterpriseConnectors: live.enterpriseConnectors === true && initial.enterpriseConnectors === true,
    intranetConnectors: live.intranetConnectors === true && initial.intranetConnectors === true,
  };
}
