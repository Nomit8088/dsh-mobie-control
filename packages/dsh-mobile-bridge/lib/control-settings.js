/** Adapts the installed DSH control APIs without exposing provider credentials or preset bodies. */
import { BridgeError, } from "@dsh-mobile/protocol";
const row = (value) => value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
const array = (value) => Array.isArray(value) ? value : [];
const text = (value) => typeof value === "string" && value.length > 0;
const identity = (value, max = 256) => text(value) && value.length <= max && value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value);
const display = (value, max, fallback = "") => (text(value) ? value : fallback).replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, max);
/** Each independent domain stays below 64KiB, even for escaped/multibyte text.
 * Three domains plus their envelope remain below the 256KiB wire budget.
 */
function fitRows(items, limit) {
    const result = [];
    let bytes = 2;
    for (const item of items.slice(0, limit)) {
        const size = Buffer.byteLength(JSON.stringify(item), "utf8") + 1;
        if (bytes + size > 64 * 1024)
            break;
        result.push(item);
        bytes += size;
    }
    return result;
}
function bounded(value, field, max = 256) {
    if (!text(value) || value.length > max || value.trim() !== value || /[\u0000-\u001f\u007f]/.test(value)) {
        throw new BridgeError("control/invalid-params", `invalid ${field}`);
    }
    return value;
}
function selection(value) {
    const item = row(value);
    if (!text(item.provider) || !text(item.model))
        return undefined;
    return { provider: item.provider, model: item.model, ...(text(item.reasoningEffort) ? { reasoningEffort: item.reasoningEffort } : {}) };
}
function domainError(error) {
    if (error instanceof BridgeError)
        return error;
    const value = row(error);
    // Preserve stable upstream codes, never serialize raw objects or configuration.
    return new BridgeError(text(value.code) ? value.code : "control/operation-failed", "DSH control operation failed");
}
export class ControlSettingsService {
    pending = new Map();
    ctx;
    controller;
    constructor(ctx, controller) {
        this.ctx = ctx;
        this.controller = controller;
    }
    get available() {
        const { modelController, presets, permissions } = this.services();
        return typeof modelController?.catalog === "function" || typeof this.controller.modelCatalog === "function"
            || typeof presets?.remoteExportList === "function" || typeof permissions?.catalog === "function";
    }
    get settingsAvailable() {
        return this.available && typeof this.controller.resolveAgent === "function" && typeof this.controller.projections === "function";
    }
    optionalService(name) {
        try {
            return this.ctx.get(name);
        }
        catch {
            return undefined;
        }
    }
    services() {
        return {
            modelController: this.optionalService("modelController"),
            presets: this.optionalService("agentPresets"),
            permissions: this.optionalService("permissionPresets"),
            commands: this.optionalService("commands"),
        };
    }
    async catalog() {
        try {
            const { modelController, presets, permissions, commands } = this.services();
            const sources = await Promise.allSettled([
                Promise.resolve().then(() => typeof modelController?.catalog === "function"
                    ? modelController.catalog() : this.controller.modelCatalog?.()),
                Promise.resolve().then(() => presets?.remoteExportList?.()),
                Promise.resolve().then(() => permissions?.catalog?.()),
            ]);
            const [modelsRaw, presetsRaw, permissionsRaw] = sources.map((result) => result.status === "fulfilled" ? result.value : undefined);
            const models = [];
            for (const groupValue of array(row(modelsRaw).groups).slice(0, 256)) {
                const group = row(groupValue);
                if (!identity(group.id))
                    continue;
                for (const modelValue of array(group.models).slice(0, 256)) {
                    const model = row(modelValue);
                    if (!identity(model.id) || models.length >= 256)
                        continue;
                    const efforts = array(row(model.reasoning).efforts).map((effort) => row(effort).id).filter((value) => identity(value, 64)).slice(0, 16);
                    models.push({
                        id: JSON.stringify([group.id, model.id]), provider: group.id, model: model.id,
                        label: display(model.name, 128, model.id),
                        ...(efforts.length > 0 ? { reasoningEfforts: efforts } : {}),
                    });
                }
            }
            const presetOptions = fitRows(array(row(presetsRaw).presets).slice(0, 1024).map(row).filter((item) => identity(item.id) && item.broken === undefined).map((item) => ({
                id: item.id, label: display(item.name, 128, item.id),
                ...(text(item.description) ? { description: display(item.description, 512) } : {}),
            })), 128);
            const permissionOptions = fitRows(array(row(permissionsRaw).options).slice(0, 1024).map(row)
                .filter((item) => text(item.value) && item.value !== "custom" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(item.value))
                .map((item) => ({ id: item.value, label: display(item.name, 128, item.value),
                ...(text(item.description) ? { description: display(item.description, 512) } : {}) })), 128);
            const modelOptions = fitRows(models, 256);
            const canResolve = typeof this.controller.resolveAgent === "function" && typeof this.controller.projections === "function";
            return {
                models: modelOptions, presets: presetOptions, permissions: permissionOptions,
                canSelectModel: canResolve && typeof this.controller.selectModel === "function" && modelOptions.length > 0,
                canSelectPreset: canResolve && typeof presets?.select === "function" && presetOptions.length > 0,
                canSelectPermission: canResolve && typeof permissions?.current === "function" && typeof commands?.execute === "function" && permissionOptions.length > 0,
                canManageWorkspaces: false,
            };
        }
        catch (error) {
            throw domainError(error);
        }
    }
    async resolve(sessionId) {
        if (typeof this.controller.resolveAgent !== "function")
            throw new BridgeError("control/unavailable");
        const resolved = row(await this.controller.resolveAgent(sessionId));
        if (resolved.error !== undefined)
            throw domainError(resolved.error);
        const agent = row(resolved.agent);
        if (agent.session === undefined || (agent.status !== "idle" && agent.status !== "running"))
            throw new BridgeError("control/unavailable", "live session controls are unavailable");
        return agent;
    }
    async read(sessionId, agent, expectedModel) {
        if (typeof this.controller.projections !== "function")
            throw new BridgeError("control/unavailable");
        const projected = row(await this.controller.projections({ sessionId }, AbortSignal.timeout(15_000)));
        const values = row(projected.values);
        const metadata = row(values.sessionListMetadata);
        if (typeof metadata.blank !== "boolean")
            throw new BridgeError("control/unavailable", "session blank-state projection unavailable");
        const modelState = row(values.modelSelection);
        const projectedModel = selection(modelState.next) ?? selection(modelState.lastUsed);
        if (expectedModel !== undefined && (projectedModel?.provider !== expectedModel.provider || projectedModel.model !== expectedModel.model
            || projectedModel.reasoningEffort !== expectedModel.reasoningEffort)) {
            throw new BridgeError("operation/unknown", "DSH has not confirmed the requested model selection");
        }
        const model = projectedModel ?? selection(agent.options);
        const { presets, permissions } = this.services();
        const preset = text(values.agentPreset) ? values.agentPreset : presets?.composedPreset?.(agent.ctx);
        const permission = permissions?.current?.(agent.session) ?? row(values.permissions).currentValue;
        return { sessionId, ...(model === undefined ? {} : { model }), ...(text(preset) ? { preset } : {}),
            ...(text(permission) ? { permission } : {}), blank: metadata.blank, running: agent.status === "running" };
    }
    async get(request, authorize) {
        const id = bounded(request.sessionId, "sessionId");
        try {
            authorize?.();
            const agent = await this.resolve(id);
            authorize?.();
            return await this.read(id, agent);
        }
        catch (error) {
            throw domainError(error);
        }
    }
    async update(request, authorize, onDispatch) {
        const id = bounded(request.sessionId, "sessionId");
        const previous = this.pending.get(id) ?? Promise.resolve();
        const operation = previous.catch(() => undefined).then(() => this.apply(id, request, authorize, onDispatch));
        this.pending.set(id, operation);
        try {
            return await operation;
        }
        catch (error) {
            throw domainError(error);
        }
        finally {
            if (this.pending.get(id) === operation)
                this.pending.delete(id);
        }
    }
    async apply(sessionId, patch, authorize, onDispatch) {
        authorize?.();
        const agent = await this.resolve(sessionId);
        authorize?.();
        const before = await this.read(sessionId, agent);
        if (patch.model === undefined && patch.preset === undefined && patch.permission === undefined)
            throw new BridgeError("control/invalid-params", "no setting supplied");
        // DSH's /permission command changes the live sandbox/approval policy. Model
        // and preset changes still require idle, including a patch mixing them with permissions.
        const needsIdle = patch.model !== undefined || patch.preset !== undefined;
        if (needsIdle && before.running)
            throw new BridgeError("session/agent-busy", "wait until the session is idle before changing settings");
        const catalog = await this.catalog();
        const { presets, commands } = this.services();
        // Validate the complete patch before the first mutation. Upstream owns the
        // actual commits; combined mutations are sequential, not an atomic transaction.
        if (patch.preset !== undefined) {
            bounded(patch.preset, "preset");
            if (!catalog.canSelectPreset)
                throw new BridgeError("control/preset-unavailable");
            if (!before.blank)
                throw new BridgeError("agent-preset/locked", "preset selection requires a blank session");
            if (!catalog.presets.some((option) => option.id === patch.preset))
                throw new BridgeError("agent-preset/not-found");
        }
        if (patch.model !== undefined) {
            if (!catalog.canSelectModel)
                throw new BridgeError("control/model-unavailable");
            bounded(patch.model.provider, "provider");
            bounded(patch.model.model, "model");
            if (patch.model.reasoningEffort !== undefined)
                bounded(patch.model.reasoningEffort, "reasoningEffort");
            const model = catalog.models.find((option) => option.provider === patch.model?.provider && option.model === patch.model?.model);
            if (model === undefined || (patch.model.reasoningEffort !== undefined && !model.reasoningEfforts?.includes(patch.model.reasoningEffort)))
                throw new BridgeError("session/model-unavailable");
        }
        if (patch.permission !== undefined) {
            bounded(patch.permission, "permission", 128);
            if (!catalog.canSelectPermission)
                throw new BridgeError("control/permission-unavailable");
            if (!catalog.permissions.some((option) => option.id === patch.permission))
                throw new BridgeError("control/invalid-permission");
        }
        const beforeMutation = () => {
            authorize?.();
            if (needsIdle && agent.status !== "idle")
                throw new BridgeError("session/agent-busy", "session became busy while loading settings");
            onDispatch?.();
        };
        if (patch.preset !== undefined) {
            beforeMutation();
            await presets.select(agent, patch.preset);
        }
        if (patch.model !== undefined) {
            beforeMutation();
            await this.controller.selectModel({
                sessionId, provider: patch.model.provider, model: patch.model.model,
                ...(patch.model.reasoningEffort === undefined ? {} : { reasoningEffort: patch.model.reasoningEffort }),
            });
        }
        if (patch.permission !== undefined) {
            beforeMutation();
            const execution = row(await commands.execute(agent, `/permission ${patch.permission}`, [], AbortSignal.timeout(15_000)));
            if (row(execution.result).kind !== "success")
                throw new BridgeError("control/permission-unavailable", "permission command was unavailable or rejected");
        }
        const settings = await this.read(sessionId, agent, patch.model);
        authorize?.();
        return settings;
    }
}
