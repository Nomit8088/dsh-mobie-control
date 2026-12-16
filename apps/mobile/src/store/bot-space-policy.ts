/**
 * P7 space policy management on Gateway (`/api/v1/app/bot-spaces/list|policy`) for one personal Bot.
 * Zero React Native imports.
 *
 * - The App only submits the owner's own choice (kind, enablement, egress, bound resources). Gateway assigns every
 *   revision and signs the upper bound for the node; the node narrows it further with live state. Nothing here
 *   widens a grant: a resource the owner did not pick is never sent.
 * - Writes are compare-and-set on the space revision (`0` creates). A `409 revision/conflict` re-reads the list and
 *   keeps the draft for the owner to re-apply.
 * - Results are dropped when the login, registration, target Bot or the store scope changed in flight.
 */
import {
  BOT_KNOWLEDGE_PROVIDER_ACTIONS,
  BOT_SPACE_CONNECTOR_IDS,
  BOT_SPACE_POLICY_MAX_RESOURCES,
  isBotSpaceId,
  parsePlatformBotSpacePolicyRequest,
  type BotKnowledgeAction,
  type BotKnowledgeProvider,
  type BotSpaceConnectorId,
  type BotSpaceKind,
  type BotSpacePolicyGrant,
  type BotSpacePolicyResourceInput,
  type PlatformBotSpacePolicyResponse,
} from "@dsh-mobile/protocol";
import type { PlatformAccountClient } from "../agent/platform-account.ts";
import type { PlatformAccountFailure } from "../agent/platform-account-wire.ts";
import type { BotCacheRegistration } from "./bot-cache.ts";

export interface SpacePolicyDraft {
  readonly spaceId: string;
  readonly kind: BotSpaceKind;
  readonly enabled: boolean;
  readonly egress: boolean;
  readonly resources: readonly BotSpacePolicyResourceInput[];
  /** Space revision the draft was made against; `0` creates the space. */
  readonly expectedRevision: number;
}

export interface SpacePolicyTarget { readonly nodeId: string; readonly botId: string }

export interface BotSpacePolicySnapshot {
  readonly target: SpacePolicyTarget | null;
  readonly status: "idle" | "loading" | "ready" | "unsupported" | "error";
  readonly policyRevision: number;
  readonly items: readonly BotSpacePolicyGrant[];
  readonly busy: boolean;
  readonly conflict: boolean;
  readonly error: string | null;
  readonly notice: string | null;
}

export const EMPTY_SPACE_POLICY: BotSpacePolicySnapshot = {
  target: null, status: "idle", policyRevision: 0, items: [], busy: false, conflict: false, error: null, notice: null,
};

export const SPACE_KIND_LABELS: Readonly<Record<BotSpaceKind, string>> = {
  personal: "个人空间",
  technical: "研发空间",
  business: "业务空间",
};

/** Kinds the owner may create from the App. */
export const SPACE_POLICY_CREATABLE_KINDS: readonly BotSpaceKind[] = ["personal", "technical"];

export function draftFromGrant(grant: BotSpacePolicyGrant): SpacePolicyDraft {
  return {
    spaceId: grant.spaceId,
    kind: grant.kind,
    enabled: grant.enabled,
    egress: grant.egress,
    resources: grant.resources.map(({ revision: _revision, ...resource }) => resource as BotSpacePolicyResourceInput),
    expectedRevision: grant.revision,
  };
}

export function newSpacePolicyDraft(kind: BotSpaceKind, spaceId: string): SpacePolicyDraft {
  return { spaceId, kind, enabled: true, egress: false, resources: [], expectedRevision: 0 };
}

const resourceKey = (resource: Pick<BotSpacePolicyResourceInput, "resourceType" | "resourceId">) =>
  `${resource.resourceType}\0${resource.resourceId}`;

/** Add or replace one resource (same type + ID). */
export function withResource(draft: SpacePolicyDraft, resource: BotSpacePolicyResourceInput): SpacePolicyDraft {
  const key = resourceKey(resource);
  const rest = draft.resources.filter(entry => resourceKey(entry) !== key);
  return { ...draft, resources: [...rest, resource] };
}

export function withoutResource(draft: SpacePolicyDraft, resourceType: BotSpacePolicyResourceInput["resourceType"], resourceId: string): SpacePolicyDraft {
  return { ...draft, resources: draft.resources.filter(entry => resourceKey(entry) !== resourceKey({ resourceType, resourceId })) };
}

export function knowledgeResource(libraryId: string, provider: BotKnowledgeProvider, actions: readonly BotKnowledgeAction[]): BotSpacePolicyResourceInput {
  const allowed = BOT_KNOWLEDGE_PROVIDER_ACTIONS[provider];
  const picked = allowed.filter(action => actions.includes(action));
  return { resourceType: "knowledge-library", resourceId: libraryId.trim(), provider, actions: picked.length > 0 ? picked : ["read"] };
}

export function connectorResource(connector: BotSpaceConnectorId, write: boolean): BotSpacePolicyResourceInput {
  return { resourceType: "connector", resourceId: connector, actions: write ? ["read", "write"] : ["read"] };
}

export function dshHostResource(hostId: string): BotSpacePolicyResourceInput {
  return { resourceType: "dsh-host", resourceId: hostId, actions: ["dispatch"] };
}

/** Local validation with the shared request parser; returns a plain Chinese reason or `null`. */
export function validateSpacePolicyDraft(draft: SpacePolicyDraft, target: SpacePolicyTarget, registrationId: string): string | null {
  if (!isBotSpaceId(draft.spaceId)) return "空间编号无效。";
  if (draft.resources.length > BOT_SPACE_POLICY_MAX_RESOURCES) return `每个空间最多绑定 ${BOT_SPACE_POLICY_MAX_RESOURCES} 项资源。`;
  for (const resource of draft.resources) {
    if (resource.resourceType === "knowledge-library" && !isBotSpaceId(resource.resourceId)) return "知识库编号只能包含字母、数字和 . _ : @ + -。";
    if (resource.resourceType === "connector" && !(BOT_SPACE_CONNECTOR_IDS as readonly string[]).includes(resource.resourceId)) return "不支持的连接器。";
  }
  return parsePlatformBotSpacePolicyRequest({ ...draft, registrationId, nodeId: target.nodeId, botId: target.botId })
    ? null : "设置内容无效，请检查后重试。";
}

export function humanizeSpacePolicyFailure(failure: PlatformAccountFailure): string {
  if (failure.code === "revision/conflict" || failure.status === 409) return "空间已在其他地方修改，已读取最新设置，请核对后再保存。";
  if (failure.status === 403 || failure.code === "permission/denied") return "当前账号无权修改此 Bot 的空间。";
  if (failure.code === "device/not-approved") return "手机登记未获批准，暂不能修改空间。";
  if (failure.error === "invalid-input") return "设置内容无效，请检查后重试。";
  if (failure.error === "invalid-response") return "服务端响应无效，结果未知，请刷新核对。";
  if (failure.status === undefined || failure.status >= 500) return "网络或服务暂时不可用，结果未知，请刷新核对。";
  return "保存失败，请重试。";
}

export interface BotSpacePolicyOptions {
  readonly account: Pick<PlatformAccountClient, "getAuthorizedSession">
    & Partial<Pick<PlatformAccountClient, "listBotSpacePolicies" | "setBotSpacePolicy">>;
  readonly registration: () => BotCacheRegistration | null | undefined;
  /** Random suffix source for new space IDs. */
  readonly randomId?: () => Promise<string>;
  /** Called after a confirmed save (e.g. to re-negotiate the open Bot connection). */
  readonly onSaved?: (target: SpacePolicyTarget, saved: PlatformBotSpacePolicyResponse, draft: SpacePolicyDraft) => void;
}

export class BotSpacePolicyStore {
  private readonly options: BotSpacePolicyOptions;
  private readonly listeners = new Set<() => void>();
  private snapshot: BotSpacePolicySnapshot = EMPTY_SPACE_POLICY;
  private scope = 0;

  constructor(options: BotSpacePolicyOptions) {
    this.options = options;
  }

  readonly getSnapshot = (): BotSpacePolicySnapshot => this.snapshot;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  get available(): boolean {
    return Boolean(this.options.account.listBotSpacePolicies && this.options.account.setBotSpacePolicy);
  }

  private publish(patch: Partial<BotSpacePolicySnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) {
      try { listener(); } catch { /* UI observer */ }
    }
  }

  /** A fresh opaque space ID for a new space (Gateway rejects a collision with `expectedRevision: 0`). */
  async newSpaceId(): Promise<string> {
    const suffix = this.options.randomId ? await this.options.randomId() : Math.random().toString(36).slice(2, 14);
    return `sp_${suffix}`;
  }

  /** Synchronous fence on logout, account switch or registration change. */
  reset(): void {
    this.scope++;
    this.snapshot = EMPTY_SPACE_POLICY;
    for (const listener of this.listeners) {
      try { listener(); } catch { /* UI observer */ }
    }
  }

  private fence(target: SpacePolicyTarget): (() => boolean) | null {
    const registration = this.options.registration();
    const login = this.options.account.getAuthorizedSession()?.loginSessionId;
    if (!registration || !login) return null;
    const scope = this.scope;
    return () => this.scope === scope && this.options.registration()?.registrationId === registration.registrationId
      && this.options.registration()?.epoch === registration.epoch
      && this.options.account.getAuthorizedSession()?.loginSessionId === login
      && this.snapshot.target?.nodeId === target.nodeId && this.snapshot.target.botId === target.botId;
  }

  /** Read-only list for one Bot; switching target drops the previous Bot's state first. */
  async open(target: SpacePolicyTarget): Promise<void> {
    if (this.snapshot.target?.nodeId !== target.nodeId || this.snapshot.target.botId !== target.botId) {
      this.scope++;
      this.snapshot = { ...EMPTY_SPACE_POLICY, target };
    }
    await this.refresh();
  }

  close(): void {
    this.reset();
  }

  async refresh(): Promise<void> {
    const target = this.snapshot.target;
    const list = this.options.account.listBotSpacePolicies;
    const registration = this.options.registration();
    if (!target || !list) {
      if (target) this.publish({ status: "unsupported" });
      return;
    }
    const current = this.fence(target);
    if (!current || !registration) {
      this.publish({ status: "error", error: "手机登记尚未确认，暂不能读取空间设置。" });
      return;
    }
    this.publish({ status: this.snapshot.status === "ready" ? "ready" : "loading", error: null });
    const result = await list.call(this.options.account, { registrationId: registration.registrationId, nodeId: target.nodeId, botId: target.botId });
    if (!current()) return;
    if (!result.ok) {
      this.publish({ status: "error", error: humanizeSpacePolicyFailure(result) });
      return;
    }
    if (result.value === null) {
      this.publish({ status: "unsupported", items: [], policyRevision: 0 });
      return;
    }
    this.publish({ status: "ready", items: result.value.items, policyRevision: result.value.policyRevision, error: null });
  }

  /** Compare-and-set save of one space. Explicit user call. */
  async save(draft: SpacePolicyDraft): Promise<{ readonly ok: boolean; readonly message: string }> {
    const target = this.snapshot.target;
    const write = this.options.account.setBotSpacePolicy;
    const registration = this.options.registration();
    if (!target || !write || this.snapshot.status === "unsupported") return { ok: false, message: "当前服务端未开放空间设置。" };
    if (this.snapshot.busy) return { ok: false, message: "正在保存" };
    if (!registration) return { ok: false, message: "手机登记尚未确认，暂不能修改空间。" };
    const invalid = validateSpacePolicyDraft(draft, target, registration.registrationId);
    if (invalid) return { ok: false, message: invalid };
    const current = this.fence(target);
    if (!current) return { ok: false, message: "登录状态已变化，请重新打开。" };
    this.publish({ busy: true, error: null, notice: null, conflict: false });
    const result = await write.call(this.options.account, {
      registrationId: registration.registrationId,
      nodeId: target.nodeId,
      botId: target.botId,
      spaceId: draft.spaceId,
      kind: draft.kind,
      enabled: draft.enabled,
      egress: draft.egress,
      resources: draft.resources,
      expectedRevision: draft.expectedRevision,
    });
    if (!current()) return { ok: false, message: "视图已变化" };
    if (!result.ok) {
      const message = humanizeSpacePolicyFailure(result);
      const conflict = result.code === "revision/conflict" || result.status === 409;
      this.publish({ busy: false, error: message, conflict });
      if (conflict) await this.refresh();
      return { ok: false, message };
    }
    this.publish({ busy: false, notice: "已保存，节点会在下次同步签名策略后生效。", policyRevision: result.value.policyRevision });
    try { this.options.onSaved?.(target, result.value, draft); } catch { /* observer */ }
    await this.refresh();
    return { ok: true, message: "已保存" };
  }
}
