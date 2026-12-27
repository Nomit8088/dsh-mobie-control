import { isBotChatModelId, } from '@dsh-mobile/protocol';
/** Preserve the account's choices, including sub-grants hidden by the connectors switch. */
export function normalizeAccountPermissions(perms, allowComputer) {
    return {
        search: perms.search,
        browser: perms.browser,
        schedules: perms.schedules,
        connectors: perms.connectors,
        ...(allowComputer && perms.computer === true ? { computer: true } : {}),
        ...(perms.enterpriseConnectors === true ? { enterpriseConnectors: true } : {}),
        ...(perms.intranetConnectors === true ? { intranetConnectors: true } : {}),
        ...(perms.dshDispatch === true ? { dshDispatch: true } : {}),
        ...(perms.multiUserGroups === true ? { multiUserGroups: true } : {}),
    };
}
/** Older nodes validate signed policies exactly. A reported false still signals support for the field. */
export function projectNodePermissions(normalized, reported, active, hasDispatchScope) {
    const { enterpriseConnectors, intranetConnectors, dshDispatch, multiUserGroups, ...base } = normalized;
    const connectorGrants = reported?.gitlabConnector !== undefined || reported?.cteamConnector !== undefined ||
        reported?.obsidianConnector !== undefined;
    return {
        ...base,
        ...(connectorGrants && enterpriseConnectors ? { enterpriseConnectors: true } : {}),
        ...((connectorGrants || reported?.knowledgeHub === true) && intranetConnectors ? { intranetConnectors: true } : {}),
        ...(dshDispatch && hasDispatchScope ? { dshDispatch: true } : {}),
        ...(reported?.multiUserGroups === true && active && multiUserGroups ? { multiUserGroups: true } : {}),
    };
}
export function deriveCapabilityPacks(permissions, reported) {
    const packs = ['core'];
    if (permissions?.search)
        packs.push('search');
    if (permissions?.browser && (reported?.browser ?? true))
        packs.push('browser');
    return packs;
}
export function storedChatModels(json) {
    return JSON.parse(json).filter(isBotChatModelId);
}
/** Directory projection and fallback for historical registrations without an owner policy. */
export function storedBotAccess(row) {
    return {
        allowedModels: storedChatModels(row.allowed_models_json),
        capabilityPacks: JSON.parse(row.capabilities_json),
    };
}
