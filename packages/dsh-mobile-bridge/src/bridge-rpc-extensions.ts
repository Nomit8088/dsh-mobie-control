/**
 * Extension RPC routing (schedules, plugin interactions, notifications,
 * attachments, deliverable files, device tools, pending approvals/questions)
 * extracted from Bridge.handleRequest.
 */
import {
  BridgeError,
  CAP_DEV_PREVIEW,
  CAP_FILE_PREVIEW,
  CAP_FILE_RESOURCE,
  CAP_FORGE_REVIEW,
  CAP_NOTIFICATION_SUBSCRIBE,
  CAP_PLUGIN_INTERACTIONS,
  CAP_TERMINAL,
  makeResOk,
  parseDevPreviewCloseArgs,
  parseDevPreviewOpenArgs,
  parseDevPreviewPortsArgs,
  parseDevPreviewRenewArgs,
  parseForgeDetailArgs,
  parseForgeDiffFilesArgs,
  parseForgeDiffPatchArgs,
  parseForgeListArgs,
  parseForgeSessionBindingsArgs,
  parseForgeSessionLinkArgs,
  parseNotificationSubscribeArgs,
  parsePluginInteractionsCancelArgs,
  parsePluginInteractionsInvokeArgs,
  parsePluginInteractionsListArgs,
  parseTerminalAttachArgs,
  parseTerminalCloseArgs,
  parseTerminalCreateArgs,
  parseTerminalDetachArgs,
  parseTerminalEnvironmentArgs,
  parseTerminalHandBackArgs,
  parseTerminalInputArgs,
  parseTerminalListArgs,
  parseTerminalRenameArgs,
  parseTerminalResizeArgs,
  parseTerminalShellsArgs,
  type DeviceCapabilityReport,
  type FilePreviewArgs,
  type FileResourceArgs,
  type ReqFrame,
  type ResFrame,
} from "@dsh-mobile/protocol";
import type { AttachmentScope, AttachmentService } from "./attachments.ts";
import type { DevPreviewOwner, DevPreviewService } from "./dev-preview.ts";
import type { DeviceConnectionInfo, DeviceToolChannel } from "./device-tools.ts";
import type { FilePreviewService } from "./file-preview.ts";
import type { FileService } from "./files.ts";
import type { ForgeBridgeService } from "./forge.ts";
import type { TerminalBridgeService } from "./terminal.ts";
import type { NotificationService } from "./notifications.ts";
import type { PendingManager } from "./pending.ts";
import type { PluginActionRegistry } from "./plugin-interactions.ts";
import type { ScheduleService } from "./schedules.ts";
import type { SessionListScope } from "./sessions.ts";
import type { MobileConnection } from "./transport.ts";
import {
  optionalNumber,
  optionalString,
  parseAttachmentBeginArgs,
  parseAttachmentChunkArgs,
  parseDeliverableTarget,
  parseFilePurpose,
  parsePendingResponse,
  parseUploadId,
  previewVersions,
  previewWindow,
  requireString,
} from "./bridge-rpc-helpers.ts";

export interface ExtensionRpcContext {
  shared: boolean;
  listScope: SessionListScope | undefined;
  objectGuard: (() => void) | undefined;
  captureLocalScope(sessionId: string, authorize: () => void): Promise<{ check: () => void }>;
  handleNasRequest(connection: MobileConnection, frame: ReqFrame): Promise<ResFrame>;
  interactionGuard(connection: MobileConnection, capability: string): () => void;
  pluginSessionGuard(connection: MobileConnection, sessionId: string, guard: () => void, allowArchived: boolean): () => Promise<void>;
  attachmentScope(): AttachmentScope;
  fileScope(): {
    deviceId: string;
    bindingId: string;
    accountId?: string;
    authorize?: (() => void) | ((sessionId: string) => void);
  };
  previewContext(connection: MobileConnection, capability: string, guard?: () => void): {
    scope: { deviceId: string; bindingId: string };
    connectionId: string;
    authorize: () => void;
  };
  deviceConnection(connection: MobileConnection): DeviceConnectionInfo;
  schedules: ScheduleService;
  pluginInteractions: PluginActionRegistry;
  notifications: NotificationService | undefined;
  attachments(): AttachmentService;
  files(): FileService;
  filePreviews(): FilePreviewService;
  deviceTools(): DeviceToolChannel;
  pending(): PendingManager;
  devPreview(): DevPreviewService | undefined;
  forge(): ForgeBridgeService | undefined;
  canUseForge(connection: MobileConnection): boolean;
  terminal(): TerminalBridgeService | undefined;
  canUseTerminal(connection: MobileConnection): boolean;
  setResponseFence?(frame: ReqFrame, fence: () => void): void;
}

export async function dispatchExtensionRpc(
  ctx: ExtensionRpcContext,
  connection: MobileConnection,
  frame: ReqFrame,
): Promise<ResFrame | undefined> {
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
      const cap = method === "schedule/catalog" || method === "schedule/get" ? "schedule/read" : method;
      const guard = ctx.interactionGuard(connection, cap);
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
      const guard = ctx.interactionGuard(connection, CAP_PLUGIN_INTERACTIONS);
      const session = ctx.pluginSessionGuard(connection, parsed.sessionId, guard, method === "plugin/interactions/list");
      await session();
      guard();
      const owner = { deviceId: connection.deviceId!, connection, assertCurrent: guard };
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
      if (args.format !== "pdf") throw new BridgeError("protocol/args-invalid");
      const parsed: FilePreviewArgs = { sessionId: requireString(args, "sessionId"), target: parseDeliverableTarget(args), format: "pdf", ...previewVersions(args) };
      const service = ctx.filePreviews();
      return makeResOk(id, method === "file/preview/stat" ? await service.previewStat(previewCtx, parsed) : await service.previewRead(previewCtx, { ...parsed, ...previewWindow(args) }));
    }
    case "file/preview/abort": {
      const previewCtx = ctx.previewContext(connection, CAP_FILE_PREVIEW, ctx.objectGuard);
      if (args.format !== "pdf") throw new BridgeError("protocol/args-invalid");
      return makeResOk(id, ctx.filePreviews().abort(previewCtx, { sessionId: requireString(args, "sessionId"), target: parseDeliverableTarget(args) }, "pdf"));
    }
    case "file/resource/stat":
    case "file/resource/read": {
      const previewCtx = ctx.previewContext(connection, CAP_FILE_RESOURCE, ctx.objectGuard);
      const parsed: FileResourceArgs = { sessionId: requireString(args, "sessionId"), target: parseDeliverableTarget(args), relativePath: requireString(args, "relativePath"), ...previewVersions(args) };
      const service = ctx.filePreviews();
      return makeResOk(id, method === "file/resource/stat" ? await service.resourceStat(previewCtx, parsed) : await service.resourceRead(previewCtx, { ...parsed, ...previewWindow(args) }));
    }
    case "file/resource/abort":
      return makeResOk(id, ctx.filePreviews().abort(ctx.previewContext(connection, CAP_FILE_RESOURCE, ctx.objectGuard), { sessionId: requireString(args, "sessionId"), target: parseDeliverableTarget(args) }, "resource"));

    case "device/capabilities": {
      if (!Array.isArray(args.tools)) throw new BridgeError("protocol/args-invalid", "tools must be an array");
      const reports = (args.tools as unknown[]).map((entry): DeviceCapabilityReport => {
        if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
          throw new BridgeError("protocol/args-invalid", "tools[] entries must be objects");
        }
        const record = entry as Record<string, unknown>;
        const state = requireString(record, "state");
        if (state !== "granted" && state !== "partial" && state !== "denied" && state !== "unavailable" && state !== "unsupported") {
          throw new BridgeError("protocol/args-invalid", "tools[].state is not a known state");
        }
        const version = optionalNumber(record, "v");
        const granted = record.granted;
        return {
          id: requireString(record, "id"),
          v: version ?? 1,
          ...(granted === undefined || !Array.isArray(granted) ? {} : { granted: granted as string[] }),
          state,
        };
      });
      return makeResOk(id, await ctx.deviceTools().setCapabilities(ctx.deviceConnection(connection), reports));
    }
    case "device/tools/list":
      return makeResOk(id, { grants: ctx.deviceTools().listGrants() });
    case "device/grant":
      return makeResOk(id, await ctx.deviceTools().grant(
        { id: connection.id, deviceId: connection.deviceId, bindingId: connection.bindingId, authEpoch: connection.authEpoch, send: (outFrame) => connection.send(outFrame) },
        { toolId: requireString(args, "toolId"), scope: requireString(args, "scope"), ...(optionalNumber(args, "expiresAt") === undefined ? {} : { expiresAt: optionalNumber(args, "expiresAt") }) },
      ));
    case "device/revoke":
      await ctx.deviceTools().revoke(
        { id: connection.id, deviceId: connection.deviceId, bindingId: connection.bindingId, authEpoch: connection.authEpoch, send: (outFrame) => connection.send(outFrame) },
        { ...(args.toolId === undefined ? {} : { toolId: requireString(args, "toolId") }), ...(args.scope === undefined ? {} : { scope: requireString(args, "scope") }) },
      );
      return makeResOk(id, {});

    case "pending/list":
      return makeResOk(id, ctx.pending().list(ctx.shared ? connection : undefined, ctx.listScope?.canRead));
    case "approval/respond":
    case "question/respond": {
      const pendingId = requireString(args, "pendingId");
      const sessionId = optionalString(args, "sessionId");
      const guard = ctx.objectGuard;
      if (!guard) throw new BridgeError("permission/denied");
      let check = guard;
      const authorize = (actual: string) => {
        check();
        if (sessionId !== undefined && sessionId !== actual) throw new BridgeError("session/not-found");
      };
      const beforeAnswer = async (actual: string) => {
        const local = await ctx.captureLocalScope(actual, guard);
        check = local.check;
        ctx.setResponseFence?.(frame, check);
      };
      const pending = ctx.pending();
      const deviceId = connection.deviceId ?? "";
      const { kind, payload } = parsePendingResponse(method, args, "exclusive");
      return makeResOk(id, await pending.respond(deviceId, connection.bindingId, pendingId, kind, payload, authorize, undefined,
        kind === "approval" && payload.value === "rejected" ? undefined : beforeAnswer));
    }

    case "dev-preview/ports":
    case "dev-preview/open":
    case "dev-preview/renew":
    case "dev-preview/close": {
      const service = ctx.devPreview();
      if (!service || !service.available) throw new BridgeError("dev-preview/unavailable");
      if (ctx.shared || connection.platformAuthorization?.mode !== "exclusive") {
        throw new BridgeError("protocol/unsupported-capability");
      }
      const previewCtx = ctx.previewContext(connection, CAP_DEV_PREVIEW, ctx.objectGuard);
      const generation = connection.generation;
      const accountId = connection.platformPrincipal?.accountId;
      if (!accountId) throw new BridgeError("protocol/not-authenticated");
      const authorize = () => {
        previewCtx.authorize();
        if (connection.generation !== generation || connection.platformAuthorization?.mode !== "exclusive") {
          throw new BridgeError("protocol/not-authenticated");
        }
      };
      authorize();
      ctx.setResponseFence?.(frame, authorize);
      const owner: DevPreviewOwner = {
        connectionId: connection.id,
        generation,
        bindingId: previewCtx.scope.bindingId,
        deviceId: previewCtx.scope.deviceId,
        accountId,
        authorize,
      };
      if (method === "dev-preview/ports") {
        const parsed = parseDevPreviewPortsArgs(args);
        const signal = AbortSignal.any([connection.signal, AbortSignal.timeout(8_000)]);
        return makeResOk(id, await service.discoverPorts(parsed.sessionId, authorize, signal));
      }
      if (method === "dev-preview/open") {
        const parsed = parseDevPreviewOpenArgs(args);
        const signal = AbortSignal.any([connection.signal, AbortSignal.timeout(5_000)]);
        return makeResOk(id, await service.open(owner, parsed, signal));
      }
      if (method === "dev-preview/renew") {
        const parsed = parseDevPreviewRenewArgs(args);
        return makeResOk(id, service.renew(owner, parsed.previewId));
      }
      const parsed = parseDevPreviewCloseArgs(args);
      return makeResOk(id, service.close(owner, parsed.previewId));
    }

    case "forge/list":
    case "forge/detail":
    case "forge/diff/files":
    case "forge/diff/patch":
    case "forge/session/bindings":
    case "forge/session/link":
    case "forge/session/unlink": {
      if (ctx.shared || !ctx.canUseForge(connection)) {
        throw new BridgeError("permission/denied", "forge requires exclusive owner");
      }
      const service = ctx.forge();
      if (!service || !service.available) throw new BridgeError("forge/unavailable");
      const guard = ctx.objectGuard;
      const generation = connection.generation;
      const authorize = () => {
        guard?.();
        if (connection.generation !== generation || !ctx.canUseForge(connection)) {
          throw new BridgeError("permission/denied", "forge requires exclusive owner");
        }
        if (!connection.negotiatedCapabilities.includes(CAP_FORGE_REVIEW)) {
          throw new BridgeError("protocol/unsupported-capability");
        }
      };
      authorize();
      ctx.setResponseFence?.(frame, authorize);
      const signal = AbortSignal.any([connection.signal, AbortSignal.timeout(15_000)]);
      switch (method) {
        case "forge/list":
          return makeResOk(id, await service.list(parseForgeListArgs(args), authorize, signal));
        case "forge/detail":
          return makeResOk(id, await service.detail(parseForgeDetailArgs(args), authorize, signal));
        case "forge/diff/files":
          return makeResOk(id, await service.diffFiles(parseForgeDiffFilesArgs(args), authorize, signal));
        case "forge/diff/patch":
          return makeResOk(id, await service.diffPatch(parseForgeDiffPatchArgs(args), authorize, signal));
        case "forge/session/bindings":
          return makeResOk(id, await service.sessionBindings(parseForgeSessionBindingsArgs(args), authorize, signal));
        case "forge/session/link":
          return makeResOk(id, await service.linkSession(parseForgeSessionLinkArgs(args), authorize, signal));
        case "forge/session/unlink":
          return makeResOk(id, await service.unlinkSession(parseForgeSessionLinkArgs(args), authorize, signal));
      }
    }

    case "terminal/list":
    case "terminal/environment":
    case "terminal/shells":
    case "terminal/create":
    case "terminal/rename":
    case "terminal/close":
    case "terminal/hand-back":
    case "terminal/attach":
    case "terminal/detach":
    case "terminal/input":
    case "terminal/resize": {
      if (ctx.shared || !ctx.canUseTerminal(connection)) {
        throw new BridgeError("permission/denied", "terminal requires exclusive owner");
      }
      const service = ctx.terminal();
      if (!service || !service.available) throw new BridgeError("terminal/unavailable");
      const guard = ctx.objectGuard;
      const generation = connection.generation;
      const authorize = () => {
        guard?.();
        if (connection.generation !== generation || !ctx.canUseTerminal(connection)) {
          throw new BridgeError("permission/denied", "terminal requires exclusive owner");
        }
        if (!connection.negotiatedCapabilities.includes(CAP_TERMINAL)) {
          throw new BridgeError("protocol/unsupported-capability");
        }
      };
      authorize();
      ctx.setResponseFence?.(frame, authorize);
      const signal = AbortSignal.any([connection.signal, AbortSignal.timeout(15_000)]);
      switch (method) {
        case "terminal/list":
          return makeResOk(id, await service.list(connection.id, parseTerminalListArgs(args), authorize, signal));
        case "terminal/environment":
          return makeResOk(id, await service.environment(connection.id, parseTerminalEnvironmentArgs(args), authorize, signal));
        case "terminal/shells":
          return makeResOk(id, await service.shells(connection.id, parseTerminalShellsArgs(args), authorize, signal));
        case "terminal/create":
          return makeResOk(id, await service.create(connection.id, parseTerminalCreateArgs(args), authorize, signal));
        case "terminal/rename":
          return makeResOk(id, await service.rename(connection.id, parseTerminalRenameArgs(args), authorize, signal));
        case "terminal/close":
          return makeResOk(id, await service.close(connection.id, parseTerminalCloseArgs(args), authorize, signal));
        case "terminal/hand-back":
          return makeResOk(id, await service.handBack(connection.id, parseTerminalHandBackArgs(args), authorize, signal));
        case "terminal/attach":
          return makeResOk(id, await service.attach(
            connection.id,
            parseTerminalAttachArgs(args),
            authorize,
            (eventFrame) => connection.send(eventFrame),
            signal,
          ));
        case "terminal/detach":
          return makeResOk(id, service.detach(connection.id, parseTerminalDetachArgs(args), authorize));
        case "terminal/input":
          return makeResOk(id, service.input(connection.id, parseTerminalInputArgs(args), authorize));
        case "terminal/resize":
          return makeResOk(id, service.resize(connection.id, parseTerminalResizeArgs(args), authorize));
      }
    }

    default:
      return undefined;
  }
}
