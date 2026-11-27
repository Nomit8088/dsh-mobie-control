/**
 * Extension RPC routing (schedules, plugin interactions, notifications,
 * attachments, deliverable files, device tools, pending approvals/questions)
 * extracted from Bridge.handleRequest.
 */
import { BridgeError, CAP_FILE_PREVIEW, CAP_FILE_RESOURCE, CAP_NOTIFICATION_SUBSCRIBE, CAP_PLUGIN_INTERACTIONS, makeResOk, parseNotificationSubscribeArgs, parsePluginInteractionsCancelArgs, parsePluginInteractionsInvokeArgs, parsePluginInteractionsListArgs, } from "@dsh-mobile/protocol";
import { optionalNumber, optionalString, parseAttachmentBeginArgs, parseAttachmentChunkArgs, parseDeliverableTarget, parseFilePurpose, parseUploadId, previewVersions, previewWindow, requireString, } from "./bridge-rpc-helpers.js";
export async function dispatchExtensionRpc(ctx, connection, frame) {
    const { id, method, args } = frame;
    switch (method) {
        case "nas/list":
        case "nas/directory":
        case "nas/read":
            return await ctx.handleNasRequest(connection, frame);
        case "schedule/catalog":
        case "schedule/get":
        case "schedule/history":
        case "schedule/update":
        case "schedule/delete":
        case "schedule/pause":
        case "schedule/resume":
        case "schedule/run": {
            const read = method === "schedule/catalog" || method === "schedule/get" || method === "schedule/history";
            const cap = method === "schedule/catalog" || method === "schedule/get" ? "schedule/read" : method;
            const guard = ctx.interactionGuard(connection, cap, !read);
            const operations = {
                "schedule/catalog": () => ctx.schedules.catalog(args),
                "schedule/get": () => ctx.schedules.get(args),
                "schedule/history": () => ctx.schedules.history(args),
                "schedule/update": () => ctx.schedules.update(args),
                "schedule/delete": () => ctx.schedules.delete(args),
                "schedule/pause": () => ctx.schedules.pause(args),
                "schedule/resume": () => ctx.schedules.resume(args),
                "schedule/run": () => ctx.schedules.run(args),
            };
            const value = await operations[method]();
            guard();
            return makeResOk(id, value);
        }
        case "plugin/interactions/list":
        case "plugin/interactions/invoke":
        case "plugin/interactions/cancel": {
            const parsed = method === "plugin/interactions/list"
                ? parsePluginInteractionsListArgs(args)
                : method === "plugin/interactions/invoke"
                    ? parsePluginInteractionsInvokeArgs(args)
                    : parsePluginInteractionsCancelArgs(args);
            const guard = ctx.interactionGuard(connection, CAP_PLUGIN_INTERACTIONS, true);
            const session = ctx.pluginSessionGuard(connection, parsed.sessionId, guard, method === "plugin/interactions/list");
            await session();
            guard();
            const owner = { deviceId: connection.deviceId, connection, assertCurrent: guard };
            const value = method === "plugin/interactions/list"
                ? ctx.pluginInteractions.list(owner, args)
                : method === "plugin/interactions/cancel"
                    ? ctx.pluginInteractions.cancel(owner, args)
                    : await ctx.pluginInteractions.invoke(owner, args);
            guard();
            await session();
            guard();
            return makeResOk(id, value);
        }
        case "notification/subscribe": {
            if (!ctx.notifications || !connection.negotiatedCapabilities.includes(CAP_NOTIFICATION_SUBSCRIBE)) {
                throw new BridgeError("protocol/unknown-method");
            }
            return makeResOk(id, ctx.notifications.subscribe(connection, parseNotificationSubscribeArgs(args)));
        }
        case "notification/unsubscribe": {
            if (!ctx.notifications || !connection.negotiatedCapabilities.includes(CAP_NOTIFICATION_SUBSCRIBE)) {
                throw new BridgeError("protocol/unknown-method");
            }
            ctx.notifications.unsubscribe(connection.id, true);
            return makeResOk(id, {});
        }
        case "attachment/begin":
            return makeResOk(id, ctx.attachments().begin(parseAttachmentBeginArgs(args), ctx.attachmentScope()));
        case "attachment/chunk":
            return makeResOk(id, ctx.attachments().chunk(parseAttachmentChunkArgs(args), ctx.attachmentScope()));
        case "attachment/commit":
            return makeResOk(id, await ctx.attachments().commit({ uploadId: parseUploadId(args) }, ctx.attachmentScope()));
        case "attachment/abort":
            return makeResOk(id, ctx.attachments().abort({ uploadId: parseUploadId(args) }, ctx.attachmentScope()));
        case "file/list":
            return makeResOk(id, await ctx.files().list(ctx.fileScope(), {
                sessionId: requireString(args, "sessionId"),
                ...(optionalNumber(args, "turnWindow") === undefined ? {} : { turnWindow: optionalNumber(args, "turnWindow") }),
                ...(optionalNumber(args, "maxItems") === undefined ? {} : { maxItems: optionalNumber(args, "maxItems") }),
            }));
        case "file/stat":
            return makeResOk(id, await ctx.files().stat(ctx.fileScope(), {
                sessionId: requireString(args, "sessionId"),
                target: parseDeliverableTarget(args),
                ...(optionalString(args, "expectedVersion") === undefined ? {} : { expectedVersion: optionalString(args, "expectedVersion") }),
            }));
        case "file/read":
            return makeResOk(id, await ctx.files().read(ctx.fileScope(), connection.id, {
                sessionId: requireString(args, "sessionId"),
                target: parseDeliverableTarget(args),
                ...(optionalNumber(args, "offset") === undefined ? {} : { offset: optionalNumber(args, "offset") }),
                ...(optionalNumber(args, "length") === undefined ? {} : { length: optionalNumber(args, "length") }),
                ...(args.purpose === undefined ? {} : { purpose: parseFilePurpose(args.purpose) }),
                ...(optionalString(args, "expectedVersion") === undefined ? {} : { expectedVersion: optionalString(args, "expectedVersion") }),
            }));
        case "file/read/abort":
            return makeResOk(id, ctx.files().abort(ctx.fileScope(), connection.id, {
                sessionId: requireString(args, "sessionId"),
                target: parseDeliverableTarget(args),
            }));
        case "file/preview/stat":
        case "file/preview/read": {
            const previewCtx = ctx.previewContext(connection, CAP_FILE_PREVIEW, ctx.objectGuard);
            if (args.format !== "pdf")
                throw new BridgeError("protocol/args-invalid");
            const parsed = { sessionId: requireString(args, "sessionId"), target: parseDeliverableTarget(args), format: "pdf", ...previewVersions(args) };
            const service = ctx.filePreviews();
            return makeResOk(id, method === "file/preview/stat" ? await service.previewStat(previewCtx, parsed) : await service.previewRead(previewCtx, { ...parsed, ...previewWindow(args) }));
        }
        case "file/preview/abort": {
            const previewCtx = ctx.previewContext(connection, CAP_FILE_PREVIEW, ctx.objectGuard);
            if (args.format !== "pdf")
                throw new BridgeError("protocol/args-invalid");
            return makeResOk(id, ctx.filePreviews().abort(previewCtx, { sessionId: requireString(args, "sessionId"), target: parseDeliverableTarget(args) }, "pdf"));
        }
        case "file/resource/stat":
        case "file/resource/read": {
            const previewCtx = ctx.previewContext(connection, CAP_FILE_RESOURCE, ctx.objectGuard);
            const parsed = { sessionId: requireString(args, "sessionId"), target: parseDeliverableTarget(args), relativePath: requireString(args, "relativePath"), ...previewVersions(args) };
            const service = ctx.filePreviews();
            return makeResOk(id, method === "file/resource/stat" ? await service.resourceStat(previewCtx, parsed) : await service.resourceRead(previewCtx, { ...parsed, ...previewWindow(args) }));
        }
        case "file/resource/abort":
            return makeResOk(id, ctx.filePreviews().abort(ctx.previewContext(connection, CAP_FILE_RESOURCE, ctx.objectGuard), { sessionId: requireString(args, "sessionId"), target: parseDeliverableTarget(args) }, "resource"));
        case "device/capabilities": {
            if (!Array.isArray(args.tools))
                throw new BridgeError("protocol/args-invalid", "tools must be an array");
            const reports = args.tools.map((entry) => {
                if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
                    throw new BridgeError("protocol/args-invalid", "tools[] entries must be objects");
                }
                const record = entry;
                const state = requireString(record, "state");
                if (state !== "granted" && state !== "partial" && state !== "denied" && state !== "unavailable" && state !== "unsupported") {
                    throw new BridgeError("protocol/args-invalid", "tools[].state is not a known state");
                }
                const version = optionalNumber(record, "v");
                const granted = record.granted;
                return {
                    id: requireString(record, "id"),
                    v: version ?? 1,
                    ...(granted === undefined || !Array.isArray(granted) ? {} : { granted: granted }),
                    state,
                };
            });
            return makeResOk(id, await ctx.deviceTools().setCapabilities(ctx.deviceConnection(connection), reports));
        }
        case "device/tools/list":
            return makeResOk(id, { grants: ctx.deviceTools().listGrants() });
        case "device/grant":
            return makeResOk(id, await ctx.deviceTools().grant({ id: connection.id, deviceId: connection.deviceId, bindingId: connection.bindingId, authEpoch: connection.authEpoch, send: (outFrame) => connection.send(outFrame) }, { toolId: requireString(args, "toolId"), scope: requireString(args, "scope"), ...(optionalNumber(args, "expiresAt") === undefined ? {} : { expiresAt: optionalNumber(args, "expiresAt") }) }));
        case "device/revoke":
            await ctx.deviceTools().revoke({ id: connection.id, deviceId: connection.deviceId, bindingId: connection.bindingId, authEpoch: connection.authEpoch, send: (outFrame) => connection.send(outFrame) }, { ...(args.toolId === undefined ? {} : { toolId: requireString(args, "toolId") }), ...(args.scope === undefined ? {} : { scope: requireString(args, "scope") }) });
            return makeResOk(id, {});
        case "pending/list":
            return makeResOk(id, ctx.pending().list(ctx.shared ? connection : undefined, ctx.listScope?.canRead));
        case "approval/respond": {
            const value = requireString(args, "value");
            if (value !== "allowed-once" && value !== "rejected")
                throw new BridgeError("protocol/args-invalid", "approval value must be allowed-once or rejected");
            return makeResOk(id, await ctx.pending().respond(connection.deviceId ?? "", connection.bindingId, requireString(args, "pendingId"), "approval", { value }));
        }
        case "question/respond": {
            if (!Array.isArray(args.answers))
                throw new BridgeError("protocol/args-invalid", "answers must be an array");
            return makeResOk(id, await ctx.pending().respond(connection.deviceId ?? "", connection.bindingId, requireString(args, "pendingId"), "question", { answers: args.answers }));
        }
        default:
            return undefined;
    }
}
