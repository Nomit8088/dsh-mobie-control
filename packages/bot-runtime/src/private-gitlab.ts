import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { BotError } from "@dsh-mobile/protocol";
import type { AppConnectorAccess } from "./app-connector-access.ts";
import type { BotAppConnections } from "./app-connections.ts";
import { gitlabWriteToolInputSchema, type GitLabIssueComment, type GitLabIssueTarget } from "./gitlab-api.ts";
import { digestApproval } from "./pending-action.ts";
import type { ReplyIssue } from "./reply-action-read.ts";

interface Binding {
  readonly threadId: string;
  readonly turnId: string;
  readonly confirmId: string;
  readonly argsDigest: string;
}

export interface GitLabApprovalContext extends Binding {
  readonly actor: AppConnectorAccess;
  readonly signal: AbortSignal;
  readonly assertAccess: () => void;
  readonly assertReceiptAccess?: () => void;
}

interface Frozen extends Binding {
  readonly replySave?: true;
  readonly instanceId: string;
  readonly revision: number;
  readonly target: GitLabIssueTarget;
}

// A receipt has no executable request, and a preview has no user-selectable note ID.
type Material = Frozen & (
  | { kind: "preview"; action: GitLabIssueComment }
  | { kind: "receipt"; noteId: number; bodyDigest: string }
);

function subject(actor: AppConnectorAccess) {
  const { account, node, botGrant } = actor.authEpoch;
  // Registration is checked by the deciding session. A second authorized device can claim the same card.
  return Buffer.from(JSON.stringify(["cetus-gitlab-comment-v1", actor.nodeId, actor.accountId, actor.botId, account, node, botGrant]));
}

function summary({ instanceId, target }: Frozen) {
  const visibility = { private: "私有", internal: "内部", public: "公开" }[target.visibility];
  const access = target.confidential ? "保密议题" : target.issues === "private" ? "仅项目成员可见的议题" : "普通议题";
  return {
    target: `GitLab ${instanceId.slice(0, 8)} · ${target.path} #${target.iid}`,
    impact: `以用户 #${target.authorId} 的身份向${visibility}项目的${access}添加一条评论`,
    risk: "评论对可查看该议题的人可见，可能触发邮件、提及或订阅通知。",
  };
}

export class PrivateGitlab {
  readonly #key: Buffer;

  constructor(private readonly connections: BotAppConnections, key: Uint8Array) {
    if (key?.byteLength !== 32) throw new Error("GitLab approvals require a 32-byte encryption key");
    this.#key = Buffer.from(key);
  }

  #seal(actor: AppConnectorAccess, data: Material) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.#key, iv);
    cipher.setAAD(subject(actor));
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(data), "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url");
  }

  #open(actor: AppConnectorAccess, sealed: string, binding?: Pick<Binding, "threadId" | "confirmId">): Material {
    try {
      if (!actor.negotiated?.includes("gitlab") || !sealed || sealed.length > 64 * 1024) throw new Error();
      const bytes = Buffer.from(sealed, "base64url");
      if (bytes.length <= 28 || bytes.toString("base64url") !== sealed) throw new Error();
      const decipher = createDecipheriv("aes-256-gcm", this.#key, bytes.subarray(0, 12));
      decipher.setAAD(subject(actor));
      decipher.setAuthTag(bytes.subarray(12, 28));
      const plaintext = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
      try {
        const item = JSON.parse(plaintext.toString("utf8")) as Material;
        if (binding && (item.threadId !== binding.threadId || item.confirmId !== binding.confirmId)) throw new Error();
        if (!this.canSeeInstance(actor, item.instanceId, item.revision)) throw new Error();
        return item;
      } finally {
        plaintext.fill(0);
      }
    } catch {
      throw new BotError("permission/denied");
    }
  }

  canSeeInstance(actor: AppConnectorAccess, instanceId: string, revision: number): boolean {
    if (!actor.negotiated?.includes("gitlab")) return false;
    try {
      const current = this.connections.listGitlabForTools(actor);
      return revision === current.revision && current.instances.some(entry => entry.instanceId === instanceId);
    } catch { return false; }
  }

  canSee(actor: AppConnectorAccess, sealed: string, binding?: Pick<Binding, "threadId" | "confirmId">): boolean {
    try {
      this.#open(actor, sealed, binding);
      return true;
    } catch {
      return false;
    }
  }

  #authorized(ctx: GitLabApprovalContext, sealed: string) {
    ctx.signal.throwIfAborted();
    ctx.assertAccess();
    const item = this.#open(ctx.actor, sealed, ctx);
    if (item.turnId !== ctx.turnId || item.argsDigest !== ctx.argsDigest ||
        (item.kind === "preview" && digestApproval({ request: item.action }) !== item.argsDigest)) throw new BotError("confirm/mismatch");
    return item;
  }

  async prepare(ctx: GitLabApprovalContext, args: Record<string, unknown>, expected?: ReplyIssue) {
    try {
      const parsed = gitlabWriteToolInputSchema.safeParse(args);
      if (!ctx.actor.negotiated?.includes("gitlab") || !parsed.success || parsed.data.request.action !== "comment_issue" ||
          digestApproval(parsed.data) !== ctx.argsDigest) return;
      const action = parsed.data.request;
      // GitLab removes CR and trailing whitespace. Never detach an input we cannot read back verbatim.
      if (action.body.includes("\r") || action.body.trimEnd() !== action.body) return;
      const { actor, threadId, turnId, confirmId, argsDigest, signal, assertAccess } = ctx;
      assertAccess();
      const { instances, revision } = this.connections.listGitlabForTools(actor);
      const instanceId = action.instanceId ?? (instances.length === 1 ? instances[0]!.instanceId : undefined);
      if (!instanceId || (expected && (expected.instanceId !== instanceId || expected.revision !== revision))) return;
      const target = await this.connections.gitlabComments(actor, instanceId, revision, signal, assertAccess).snapshot(action, !!expected);
      if (expected && (expected.projectId !== target.projectId || expected.iid !== target.iid ||
          (expected.projectPath !== undefined && expected.projectPath !== target.path) ||
          expected.issueId !== target.issueId || expected.updatedAt !== target.updatedAt)) return;
      const frozen = { threadId, turnId, confirmId, argsDigest, instanceId, revision, target, ...(expected && { replySave: true as const }) };
      const sealed = this.#seal(actor, { ...frozen, kind: "preview", action });
      return { sealed, instanceId, connectorRevision: revision, targetRevision: digestApproval(target), ...summary(frozen) };
    } catch {
      // Only before retirement may an unsupported or unverifiable call stay on the serial path.
      return;
    }
  }

  revise(ctx: GitLabApprovalContext, sealed: string, body: string) {
    const item = this.#authorized(ctx, sealed);
    if (item.kind !== "preview" || body.includes("\r") || body.trimEnd() !== body) throw new BotError("private/stale");
    const input = gitlabWriteToolInputSchema.safeParse({ request: { ...item.action, body } });
    if (!input.success || input.data.request.action !== "comment_issue") throw new BotError("protocol/args-invalid");
    const argsDigest = digestApproval(input.data);
    // Keep the original issue and connection snapshot. Execution will recheck both before POST.
    const next = this.#seal(ctx.actor, { ...item, action: input.data.request, argsDigest });
    return { argsDigest, sealed: next, details: this.details({ ...ctx, argsDigest }, next) };
  }

  details(ctx: GitLabApprovalContext, sealed: string) {
    const item = this.#authorized(ctx, sealed);
    const { target, impact, risk } = summary(item);
    return [
      { label: "对象", value: target }, { label: "影响", value: impact }, { label: "风险", value: risk },
      item.kind === "preview" ? { label: "评论全文", value: item.action.body } : { label: "评论编号", value: String(item.noteId) },
    ];
  }

  async executeOnce(ctx: GitLabApprovalContext, sealed: string, onStart: () => void, onEvidence: (receipt: string) => void):
    Promise<"not_executed" | "succeeded" | "unknown" | "failed"> {
    let started = false;
    let responded = false;
    try {
      const item = this.#authorized(ctx, sealed);
      if (item.kind !== "preview") return "not_executed";
      const { action, kind: _kind, ...frozen } = item;
      const { actor, signal, assertAccess } = ctx;
      // Only the response of this single POST can outlive the card. Snapshot, dial and
      // the separate inspect() request all need the original card and message.
      const assertReceiptAccess = ctx.assertReceiptAccess ?? assertAccess;
      const api = this.connections.gitlabComments(actor, item.instanceId, item.revision, signal,
        () => started ? assertReceiptAccess() : assertAccess());
      const current = await api.snapshot(action, item.replySave);
      if (digestApproval(current) !== digestApproval(item.target)) return "not_executed";
      const noteId = await api.post(current, action.body, () => {
        signal.throwIfAborted();
        assertAccess();
        if (started) throw new BotError("confirm/already-consumed");
        // Synchronous SQLite CAS. Never accept a pending Promise or negative result as a permit.
        const permit: unknown = onStart();
        if (permit !== undefined && permit !== true) throw new BotError("confirm/already-consumed");
        started = true;
      });
      responded = true;
      if (!started || typeof noteId !== "number" || !Number.isSafeInteger(noteId) || noteId <= 0) return "unknown";
      signal.throwIfAborted();
      assertReceiptAccess();
      if (!this.canSeeInstance(actor, item.instanceId, item.revision)) return "unknown";
      const bodyDigest = createHash("sha256").update(action.body).digest("hex");
      const receipt = this.#seal(actor, { ...frozen, kind: "receipt", noteId, bodyDigest });
      onEvidence(receipt);
      return this.inspect(ctx, receipt);
    } catch (error) {
      if (!started) return "not_executed";
      return !responded && error instanceof BotError && error.code === "connector/auth-failed" ? "failed" : "unknown";
    }
  }

  async inspect(ctx: GitLabApprovalContext, receipt: string): Promise<"succeeded" | "unknown"> {
    try {
      const item = this.#authorized(ctx, receipt);
      if (item.kind !== "receipt") return "unknown";
      const api = this.connections.gitlabComments(ctx.actor, item.instanceId, item.revision, ctx.signal, ctx.assertAccess);
      return await api.inspect(item.target, item.noteId, item.bodyDigest) ? "succeeded" : "unknown";
    } catch {
      return "unknown";
    }
  }
}
