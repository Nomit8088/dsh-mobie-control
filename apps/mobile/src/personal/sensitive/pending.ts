import {
  isPersonalResourceId, personalHash, platformExact, platformInteger,
  type PendingItemApproval, type PendingItemQuestion, type QuestionAnswerItem, type QuestionItem,
} from "@dsh-mobile/protocol";
import { validateQuestionAnswers } from "../../store/logic.ts";
import { parsePending } from "../../store/platform-business/parsers.ts";
import type { PersonalClient } from "../access.ts";
import type { PersonalOperations } from "../operations.ts";
import type { Session } from "../workbench.ts";

export type PersonalCard = { interactionKey: string; callId: string } &
  (PendingItemApproval | Omit<PendingItemQuestion, "questions"> & { questions: QuestionItem[] });
export type PersonalDecision = { kind: "approval"; value: "allowed-once" | "rejected" }
  | { kind: "question"; answers: QuestionAnswerItem[] };

export const permitted = (session: Session, kind: unknown) =>
  kind === "approval" ? session.canApprove : kind === "question" && session.canAnswer;
const live = (item: PersonalCard) => item.answerable && (item.expiresAt === undefined || item.expiresAt > Date.now());
const stale = () => new Error("permission/denied");

/** The personal list is binding-wide. Filter each card against its own session grant before projecting it. */
export async function readPersonalCards(client: PersonalClient, sessions: readonly Session[], current: () => boolean, minimumRevision = -1) {
  const grants = new Map(sessions.filter(s => s.canApprove || s.canAnswer).map(s => [s.sessionId, s]));
  if (!grants.size || !current()) throw stale();
  const response = await client.read("pending/list", {}) as { revision: number; items: unknown[] };
  client.check();
  if (!current() || !platformExact(response, { revision: platformInteger, items: Array.isArray }) || response.revision < minimumRevision) throw stale();
  const items: PersonalCard[] = [];
  const keys = new Set<string>();
  for (const raw of response.items) {
    const row = parsePending(raw);
    const session = row && grants.get(row.sessionId);
    if (!row || !session || !permitted(session, row.kind)) continue;
    if (row.agentId !== row.sessionId || !isPersonalResourceId(row.pendingId) || !isPersonalResourceId(row.callId)
      || !isPersonalResourceId(row.interactionKey) || keys.has(row.interactionKey)) throw stale();
    keys.add(row.interactionKey);
    const card = row as PersonalCard;
    if (card.kind === "question" && (card.questions.length > 64 || new Set(card.questions.map(q => q.id)).size !== card.questions.length
      || card.questions.some(q => !isPersonalResourceId(q.id)))) throw stale();
    if (live(card)) items.push(card);
  }
  return { revision: response.revision, items };
}

/** Never take an actionable card from a notification, old screen or settlement event. */
export class PersonalPending {
  private readonly session: Session;
  private readonly client: PersonalClient;
  private cards = new Map<PersonalCard, string>();
  private revision = -1;
  private generation = 0;
  private closed = new Set<string>();

  constructor(client: PersonalClient, session: Session) {
    this.client = client;
    this.session = session;
  }

  invalidate(closedKey?: string) {
    if (closedKey) this.closed.add(closedKey);
    this.cards.clear();
    this.generation++;
  }

  private async fetch() {
    const generation = this.generation;
    const response = await readPersonalCards(this.client, [this.session], () => generation === this.generation, this.revision);
    if (generation !== this.generation || response.revision < this.revision) throw stale();
    this.revision = response.revision;
    return response.items.filter(row => !this.closed.has(row.interactionKey));
  }

  async list() {
    this.invalidate();
    const generation = this.generation;
    const items = await this.fetch();
    if (generation !== this.generation) throw stale();
    this.cards = new Map(items.map(item => [item, personalHash(item)]));
    return items;
  }

  async submit(ops: PersonalOperations, card: PersonalCard, decision: PersonalDecision) {
    const digest = this.cards.get(card);
    if (!digest || digest !== personalHash(card) || !live(card) || card.kind !== decision.kind) throw stale();
    if (card.kind === "question" && decision.kind === "question" && !validateQuestionAnswers(card.questions, decision.answers).ok) {
      throw new Error("protocol/args-invalid");
    }
    const answer = decision.kind === "approval" ? { kind: "approval" as const, value: decision.value }
      : { kind: "question" as const, answers: decision.answers.map(a => ({ ...a, selected: [...a.selected] })) };
    const original = this.generation;
    const current = () => original === this.generation && this.cards.has(card) && live(card) && personalHash(card) === digest;
    const items = await this.fetch();
    if (!current() || !items.some(fresh => personalHash(fresh) === digest)) throw stale();
    const { sessionId, pendingId, interactionKey } = card;
    const target = { sessionId, pendingId, interactionKey };
    try {
      return answer.kind === "approval" ? await ops.respond("approval/respond", { ...target, value: answer.value }, current)
        : await ops.respond("question/respond", { ...target, answers: answer.answers }, current);
    } finally { this.cards.delete(card); }
  }
}
