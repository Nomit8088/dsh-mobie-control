/**
 * File policy engine (D2, 需求① 读写分离): the App-level enforcement layer
 * above OS-level grants (docs/archive/research/device-capabilities-android.md §6).
 *
 * Two-level model, stated plainly:
 *  - L1 OS grants (SAF tree URIs with persistable flags, or All files access)
 *    are the CAPABILITY source — what the kernel can physically touch;
 *  - L2 this engine is the PERMISSION layer — what a caller (DSH tool or the
 *    on-device agent) may do. "Read-only" only exists here: a rw OS grant plus
 *    an ro App grant reads and refuses writes, and the phone kernel refuses
 *    anything outside an L1 root regardless of what L2 says.
 *
 * Failure closed: unknown roots, expired grants, exhausted tickets and
 * read-only targets all deny with a machine-readable reason; nothing is ever
 * "allowed by default".
 */
import type { KeyValueStore } from "../contracts/storage.ts";

export type GrantMode = "ro" | "rw";
export type GrantSource = "saf" | "allfiles" | "appdir";

export interface FileGrant {
  /** Stable id, e.g. `saf:<treeDocId-hash>`. */
  grantId: string;
  /** Display name, e.g. 「相册 (DCIM)」. */
  displayName: string;
  /** SAF tree URI (`content://…`) — absent for path-backed sources. */
  treeUri?: string;
  /** Absolute path — only for allfiles/appdir sources. */
  absPath?: string;
  mode: GrantMode;
  source: GrantSource;
  /** epoch ms; null = until revoked. */
  expiresAt: number | null;
  createdAt: number;
  revokedAt?: number;
}

export interface WriteTicket {
  ticketId: string;
  grantId: string;
  /** Path prefix (for path-backed sources) the ticket covers. */
  targetPrefix: string;
  expiresAt: number;
  maxOps: number;
  usedOps: number;
  /** Which user gesture produced the ticket — audit trail only. */
  approvedBy: "ui-confirm";
  createdAt: number;
}

export type DenyReason =
  | "no-grant"
  | "outside-root"
  | "read-only"
  | "expired"
  | "revoked"
  | "needs-ticket"
  | "ticket-exhausted"
  | "ticket-expired";

export type FileOp = "list" | "read" | "stat" | "write" | "create" | "delete" | "rename";

export type PolicyDecision =
  | { kind: "allow"; grant: FileGrant; viaTicket?: WriteTicket }
  | { kind: "deny"; reason: DenyReason }
  | { kind: "needs-confirm"; grant: FileGrant; prompt: { path: string; bytes?: number } };

export interface PolicyAuditEntry {
  at: number;
  op: FileOp;
  grantId: string | null;
  /** Normalized target (URI or path) — display form, never content. */
  target: string;
  bytes?: number;
  decision: "allow" | "deny" | "needs-confirm" | "ticket-issued";
  denyReason?: DenyReason;
  ticketId?: string;
}

export interface FilePolicyStore {
  loadGrants(): Promise<FileGrant[]>;
  saveGrants(grants: FileGrant[]): Promise<void>;
  loadTickets(): Promise<WriteTicket[]>;
  saveTickets(tickets: WriteTicket[]): Promise<void>;
  /** Append-only audit; implementations may cap length. */
  appendAudit(entry: PolicyAuditEntry): Promise<void>;
  /** Most recent audit entries, newest last. */
  loadAudit(limit: number): Promise<PolicyAuditEntry[]>;
}

const TICKET_TTL_MS = 10 * 60_000;
const TICKET_MAX_OPS = 50;
const MAX_AUDIT_ENTRIES = 500;

/**
 * Longest-prefix match with strictest-wins: when two grants cover the same
 * target with different modes, the READ-ONLY one governs (§6.6 rule).
 */
export function selectGrant(grants: readonly FileGrant[], target: string, now: number): { grant: FileGrant } | { deny: DenyReason } {
  const candidates: FileGrant[] = [];
  for (const grant of grants) {
    if (grant.revokedAt !== undefined) continue;
    if (grant.expiresAt !== null && grant.expiresAt <= now) continue;
    if (!grantCovers(grant, target)) continue;
    candidates.push(grant);
  }
  if (candidates.length === 0) {
    return { deny: grants.some((grant) => grantCovers(grant, target)) ? "expired" : "outside-root" };
  }
  candidates.sort((a, b) => coverageDepth(b, target) - coverageDepth(a, target) || (a.mode === "ro" ? -1 : 1));
  const grant = candidates[0];
  if (grant === undefined) return { deny: "outside-root" };
  return { grant };
}

function grantCovers(grant: FileGrant, target: string): boolean {
  if (grant.treeUri !== undefined) {
    // SAF roots: both sides are tree URIs; compare the tree prefix.
    return target === grant.treeUri || target.startsWith(grant.treeUri + "/");
  }
  if (grant.absPath !== undefined) {
    const base = grant.absPath.endsWith("/") ? grant.absPath : grant.absPath + "/";
    return target === grant.absPath || target.startsWith(base);
  }
  return false;
}

function prefixCovers(prefix: string, target: string): boolean {
  return target === prefix || target.startsWith(prefix.endsWith("/") ? prefix : prefix + "/");
}

function coverageDepth(grant: FileGrant, target: string): number {
  const anchor = grant.treeUri ?? grant.absPath ?? "";
  return anchor.length;
}

export class FilePolicyEngine {
  private readonly store: FilePolicyStore;
  private readonly now: () => number;

  constructor(store: FilePolicyStore, now: () => number = () => Date.now()) {
    this.store = store;
    this.now = now;
  }

  async listGrants(): Promise<FileGrant[]> {
    const grants = await this.store.loadGrants();
    return grants.filter((grant) => grant.revokedAt === undefined);
  }

  async addGrant(input: Omit<FileGrant, "grantId" | "createdAt">): Promise<FileGrant> {
    const grants = await this.store.loadGrants();
    const grantId = "g_" + Math.random().toString(36).slice(2, 12);
    const grant: FileGrant = { ...input, grantId, createdAt: this.now() };
    // Re-granting the same root refreshes it instead of duplicating.
    const existingIndex = grants.findIndex((candidate) => grantCovers(candidate, grant.treeUri ?? grant.absPath ?? "") && candidate.source === grant.source && (candidate.treeUri ?? candidate.absPath) === (grant.treeUri ?? grant.absPath));
    if (existingIndex >= 0) grants[existingIndex] = grant;
    else grants.push(grant);
    await this.store.saveGrants(grants);
    await this.audit({ at: this.now(), op: "stat", grantId, target: grant.treeUri ?? grant.absPath ?? "", decision: "allow" });
    return grant;
  }

  async revokeGrant(grantId: string): Promise<void> {
    const grants = await this.store.loadGrants();
    const grant = grants.find((candidate) => candidate.grantId === grantId);
    if (grant === undefined) return;
    grant.revokedAt = this.now();
    await this.store.saveGrants(grants);
    // Revocation kills outstanding tickets on that grant.
    const tickets = (await this.store.loadTickets()).filter((ticket) => ticket.grantId !== grantId);
    await this.store.saveTickets(tickets);
  }

  /** Read-side resolve: any covering grant allows read (ro included). */
  async resolveRead(target: string): Promise<PolicyDecision> {
    const selected = selectGrant(await this.store.loadGrants(), target, this.now());
    if ("deny" in selected) {
      await this.audit({ at: this.now(), op: "read", grantId: null, target, decision: "deny", denyReason: selected.deny });
      return { kind: "deny", reason: selected.deny };
    }
    const decision: PolicyDecision = { kind: "allow", grant: selected.grant };
    await this.audit({ at: this.now(), op: "read", grantId: selected.grant.grantId, target, decision: "allow" });
    return decision;
  }

  /**
   * Write-side resolve: a covering rw grant alone is NOT enough — a live
   * WriteTicket must cover the target, else the caller must confirm
   * (needs-confirm) and then call {@link approveWrite}.
   */
  async resolveWrite(target: string, bytes?: number): Promise<PolicyDecision> {
    const now = this.now();
    const selected = selectGrant(await this.store.loadGrants(), target, now);
    if ("deny" in selected) {
      await this.audit({ at: now, op: "write", grantId: null, target, decision: "deny", denyReason: selected.deny });
      return { kind: "deny", reason: selected.deny };
    }
    if (selected.grant.mode === "ro") {
      await this.audit({ at: now, op: "write", grantId: selected.grant.grantId, target, decision: "deny", denyReason: "read-only" });
      return { kind: "deny", reason: "read-only" };
    }
    const ticket = this.liveTicket(await this.store.loadTickets(), selected.grant.grantId, target, now);
    if (ticket !== undefined) {
      await this.audit({ at: now, op: "write", grantId: selected.grant.grantId, target, decision: "allow", ticketId: ticket.ticketId });
      return { kind: "allow", grant: selected.grant, viaTicket: ticket };
    }
    await this.audit({ at: now, op: "write", grantId: selected.grant.grantId, target, decision: "needs-confirm" });
    return { kind: "needs-confirm", grant: selected.grant, prompt: { path: target, ...(bytes === undefined ? {} : { bytes }) } };
  }

  /** User confirmed a needs-confirm: issue a short-lived, bounded ticket. */
  async approveWrite(grantId: string, targetPrefix: string): Promise<WriteTicket> {
    const now = this.now();
    const grants = await this.store.loadGrants();
    const grant = grants.find((candidate) => candidate.grantId === grantId && candidate.revokedAt === undefined);
    if (grant === undefined || grant.mode !== "rw" || (grant.expiresAt !== null && grant.expiresAt <= now) || !grantCovers(grant, targetPrefix)) throw new Error("grant is not writable");
    const ticket: WriteTicket = {
      ticketId: "wt_" + Math.random().toString(36).slice(2, 12),
      grantId,
      targetPrefix,
      expiresAt: now + TICKET_TTL_MS,
      maxOps: TICKET_MAX_OPS,
      usedOps: 0,
      approvedBy: "ui-confirm",
      createdAt: now,
    };
    const tickets = await this.store.loadTickets();
    tickets.push(ticket);
    await this.store.saveTickets(tickets);
    await this.audit({ at: now, op: "write", grantId, target: targetPrefix, decision: "ticket-issued", ticketId: ticket.ticketId });
    return ticket;
  }

  /** Consume one operation from a ticket; exhausted tickets deny. */
  async consumeTicket(ticketId: string, target: string): Promise<{ ok: true } | { ok: false; reason: DenyReason }> {
    const now = this.now();
    const tickets = await this.store.loadTickets();
    const ticket = tickets.find((candidate) => candidate.ticketId === ticketId);
    if (ticket === undefined) return { ok: false, reason: "needs-ticket" };
    if (ticket.expiresAt <= now) return { ok: false, reason: "ticket-expired" };
    if (!prefixCovers(ticket.targetPrefix, target)) return { ok: false, reason: "outside-root" };
    const selected = selectGrant(await this.store.loadGrants(), target, now);
    if ("deny" in selected) return { ok: false, reason: selected.deny };
    if (selected.grant.grantId !== ticket.grantId || selected.grant.mode !== "rw") return { ok: false, reason: "read-only" };
    if (ticket.usedOps >= ticket.maxOps) return { ok: false, reason: "ticket-exhausted" };
    ticket.usedOps += 1;
    await this.store.saveTickets(tickets);
    return { ok: true };
  }

  async recentAudit(limit = 50): Promise<PolicyAuditEntry[]> {
    return this.store.loadAudit(limit);
  }

  private liveTicket(tickets: readonly WriteTicket[], grantId: string, target: string, now: number): WriteTicket | undefined {
    return tickets.find(
      (ticket) => ticket.grantId === grantId && ticket.expiresAt > now && prefixCovers(ticket.targetPrefix, target) && ticket.usedOps < ticket.maxOps,
    );
  }

  private async audit(entry: PolicyAuditEntry): Promise<void> {
    await this.store.appendAudit(entry);
  }
}

/** KeyValueStore-backed persistence (grants/tickets/audit under one prefix). */
export function createFilePolicyStore(storage: KeyValueStore, prefix = "dsh-mobile/files/v1/"): FilePolicyStore {
  const auditKey = prefix + "audit";
  return {
    async loadGrants() {
      const raw = await storage.get(prefix + "grants");
      return raw === null ? [] : safeArray<FileGrant>(raw);
    },
    async saveGrants(grants) {
      await storage.set(prefix + "grants", JSON.stringify(grants));
    },
    async loadTickets() {
      const raw = await storage.get(prefix + "tickets");
      return raw === null ? [] : safeArray<WriteTicket>(raw);
    },
    async saveTickets(tickets) {
      await storage.set(prefix + "tickets", JSON.stringify(tickets));
    },
    async appendAudit(entry) {
      const raw = await storage.get(auditKey);
      const log = raw === null ? [] : safeArray<PolicyAuditEntry>(raw);
      log.push(entry);
      await storage.set(auditKey, JSON.stringify(log.slice(-MAX_AUDIT_ENTRIES)));
    },
    async loadAudit(limit) {
      const log = await readAuditFrom(storage, auditKey);
      return log.slice(-limit);
    },
  };
}

async function readAuditFrom(storage: KeyValueStore, key: string): Promise<PolicyAuditEntry[]> {
  const raw = await storage.get(key);
  return raw === null ? [] : safeArray<PolicyAuditEntry>(raw);
}

function safeArray<T>(raw: string): T[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}
