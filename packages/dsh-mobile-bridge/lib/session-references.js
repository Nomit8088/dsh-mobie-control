import { BridgeError, SESSION_REFERENCE_LIMITS, } from "@dsh-mobile/protocol";
const CONTROLS = /[\u0000-\u001f\u007f-\u009f]/u;
const { queryChars, itemChars, itemsPerSource } = SESSION_REFERENCE_LIMITS;
function parseArgs(raw) {
    const { sessionId, query, quoted } = raw;
    if (typeof sessionId !== "string" || sessionId.trim() === "" || sessionId.length > 512 || CONTROLS.test(sessionId)
        || typeof query !== "string" || query.length > queryChars || CONTROLS.test(query) || typeof quoted !== "boolean") {
        throw new BridgeError("protocol/args-invalid");
    }
    return { sessionId, query, quoted };
}
function projectFile(row, quoted) {
    const { path, kind } = row;
    if (typeof path !== "string" || path === "" || CONTROLS.test(path) || path.includes('"')
        || (kind !== "file" && kind !== "directory"))
        return undefined;
    // DSH's file reference grammar keeps the quote open for directory descent.
    const label = kind === "directory" ? `${path}/` : path;
    const quote = quoted || /\s/u.test(label);
    return { kind, label, mention: `@${quote ? '"' : ""}${label}${quote && kind === "file" ? '"' : ""}` };
}
function projectSession(row) {
    const { mention } = row;
    const label = row.displayTitle ?? row.label;
    if (typeof label !== "string" || label.trim() === "" || CONTROLS.test(label)
        || typeof mention !== "string" || !mention.startsWith("@[") || CONTROLS.test(mention))
        return undefined;
    return { kind: "session", label, mention };
}
function collect(value, project) {
    if (!Array.isArray(value))
        return [];
    const result = [];
    const seen = new Set();
    for (const row of value) {
        if (typeof row !== "object" || row === null || Array.isArray(row))
            continue;
        const item = project(row);
        if (!item || item.label.length > itemChars || item.mention.length > itemChars || seen.has(item.mention))
            continue;
        seen.add(item.mention);
        result.push(item);
        if (result.length >= itemsPerSource)
            break;
    }
    return result;
}
export class SessionReferenceService {
    controller;
    getService;
    constructor(controller, getService) {
        this.controller = controller;
        this.getService = getService;
    }
    sources() {
        const files = this.getService("fileReferences");
        const sessions = this.getService("sessionReferenceResolver");
        return {
            files: typeof files?.list === "function" ? files.list.bind(files) : undefined,
            sessions: typeof sessions?.remoteExportCandidates === "function" ? sessions.remoteExportCandidates.bind(sessions) : undefined,
        };
    }
    get available() {
        const { files, sessions } = this.sources();
        return typeof this.controller.resolveAgent === "function" && (files !== undefined || sessions !== undefined);
    }
    async list(raw, signal, authorize) {
        const { sessionId, query, quoted } = parseArgs(raw);
        const { files, sessions } = this.sources();
        if (typeof this.controller.resolveAgent !== "function" || (!files && (quoted || !sessions)))
            return { available: false };
        authorize();
        if (signal.aborted)
            return { available: false };
        const resolved = await Promise.resolve().then(() => this.controller.resolveAgent(sessionId)).catch(() => undefined);
        authorize();
        if (signal.aborted || !resolved || !("agent" in resolved) || !resolved.agent)
            return { available: false };
        const { agent } = resolved;
        const [fileItems, sessionItems] = await Promise.allSettled([
            files && Promise.resolve().then(() => files(agent, query, signal)),
            !quoted && sessions && Promise.resolve().then(() => sessions(agent, query, signal)),
        ]);
        authorize();
        if (signal.aborted)
            return { available: false };
        const fileRows = fileItems.status === "fulfilled" && Array.isArray(fileItems.value) ? fileItems.value : undefined;
        const sessionRows = sessionItems.status === "fulfilled" && Array.isArray(sessionItems.value) ? sessionItems.value : undefined;
        if (!fileRows && !sessionRows)
            return { available: false };
        return { available: true, candidates: [
                ...collect(fileRows, row => projectFile(row, quoted)),
                ...collect(sessionRows, projectSession),
            ] };
    }
}
