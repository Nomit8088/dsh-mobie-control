import {
  BOT_MEMORY_MAX_CONTENT,
  type BotMemoryCategory,
  type BotMemoryScope,
} from "@dsh-mobile/protocol";
import { detectMemoryInjection, detectMemorySecret } from "../memory-guard.ts";
import type { BotMemoryStore } from "../memory-store.ts";
import type { BotSpaceMemory, SpaceMemoryView } from "../space-memory.ts";
import { memoryDirectives } from "./turn-intent.ts";

export interface ExtractedMemoryCandidate {
  readonly scope: BotMemoryScope;
  readonly category: BotMemoryCategory;
  readonly key?: string;
  readonly content: string;
  readonly tags?: readonly string[];
  readonly pinned?: boolean;
}

/**
 * Lightweight, deterministic post-turn extractor inspecting ONLY the user's direct turn message
 * (never webpage/email/connector/attachment outputs) to extract explicit durable preferences
 * or user profile facts without blocking the primary reply stream.
 */
export function extractDurableMemoryCandidates(
  userText: string,
  inheritAccountMemory: boolean,
): ExtractedMemoryCandidate[] {
  const raw = userText.trim();
  if (raw.length < 4 || raw.length > 4_000) return [];
  if (detectMemorySecret(raw).rejected || detectMemoryInjection(raw)) return [];
  const trimmed = memoryDirectives(raw).filter(m => m.tool === "bot_memory_save").map(m => m.clause).join("\n");
  if (!trimmed) return [];

  const out: ExtractedMemoryCandidate[] = [];
  const seenKeys = new Set<string>();
  const push = (candidate: ExtractedMemoryCandidate) => {
    const content = candidate.content.trim().slice(0, BOT_MEMORY_MAX_CONTENT);
    if (content.length < 3) return;
    if (detectMemorySecret(content).rejected || detectMemoryInjection(content)) return;
    const dedupKey = candidate.key ?? `${candidate.scope}:${content.toLowerCase()}`;
    if (seenKeys.has(dedupKey)) return;
    seenKeys.add(dedupKey);
    out.push({ ...candidate, content });
  };

  const accountOrBot: BotMemoryScope = inheritAccountMemory ? "account" : "bot";

  // 1. Preferred name / 称呼
  const zhName = /(?:请?叫我|请?称呼我为?|我的名字是)\s*[「"']?([\u4e00-\u9fffA-Za-z0-9_-]{1,24})[」"']?/.exec(trimmed);
  const enName = /\b(?:call me|my name is|prefer to be called)\s+["']?([A-Za-z0-9_-]{2,24})["']?/i.exec(trimmed);
  const preferredName = zhName?.[1] ?? enName?.[1];
  if (preferredName) {
    push({
      scope: accountOrBot,
      category: "profile",
      key: "preferred_name",
      content: `称呼偏好：请称呼用户为「${preferredName}」`,
      tags: ["称呼"],
      pinned: true,
    });
  }

  // 2. Language / response style preference
  const zhStyle = /(?:以后|之后|默认|始终|总是)?(?:请)?(?:用|使用)(中文|英文|英语|中英双语|简洁风格|分点|表格)(?:回复|回答|输出|沟通)/.exec(trimmed);
  if (zhStyle?.[1]) {
    push({
      scope: accountOrBot,
      category: "preference",
      key: "reply_style",
      content: `回复风格偏好：优先使用${zhStyle[1]}回复`,
      tags: ["风格"],
    });
  } else {
    const enStyle = /\b(?:always|please)\s+(?:reply|respond|answer)\s+in\s+(English|Chinese|concise bullet points|short answers)\b/i.exec(trimmed);
    if (enStyle?.[1]) {
      push({
        scope: accountOrBot,
        category: "preference",
        key: "reply_style",
        content: `Reply style preference: respond in ${enStyle[1]}`,
        tags: ["style"],
      });
    }
  }

  // 3. Explicit "记住..." / "Remember that..." directive
  const zhRemember = /(?:请)?记住(?:一下)?[：:，,]?\s*([^\n。！？!?]{4,180})/.exec(trimmed);
  const enRemember = /\b(?:please\s+)?remember\s+that\s+([^\n.!?]{4,180})/i.exec(trimmed);
  const explicitFact = (zhRemember?.[1] ?? enRemember?.[1])?.trim();
  if (explicitFact && !explicitFact.includes("密码") && !/password|token|secret/i.test(explicitFact)) {
    const isBotScoped = /(?:本\s*bot|这个助手|这个机器人|在这个话题|项目|工作流|日报|周报)/i.test(trimmed);
    push({
      scope: isBotScoped ? "bot" : accountOrBot,
      category: isBotScoped ? "workflow" : "fact",
      content: explicitFact,
      tags: ["auto"],
    });
  }

  return out;
}

export interface RunPostTurnExtractionParams {
  readonly botId: string;
  readonly accountId: string;
  readonly userText: string;
  readonly memoryEnabled: boolean;
  readonly inheritAccountMemory: boolean;
  readonly alreadySavedThisTurn: boolean;
  /** Legacy L1/L2 store; unused (and may be omitted) when `space` is set. */
  readonly store?: BotMemoryStore;
  readonly maxAccountMemories: number;
  readonly maxBotMemories: number;
  readonly now?: number;
  /**
   * P7 target captured when the turn ran. Every candidate, including account-level ones, is written
   * only into this space, never as a global preference. `check` re-validates the original grant
   * before each write; once it throws nothing more is written.
   */
  readonly space?: {
    readonly memory: BotSpaceMemory;
    readonly view: SpaceMemoryView & { readonly spaceId: string };
    readonly check: () => void;
  };
}

/**
 * Executes lightweight post-turn extraction safely (respecting locked entries, secret filter,
 * dedup/slot overwrite, and scope limits). Swallows non-fatal per-item rejections (e.g. locked).
 */
export function runPostTurnMemoryExtraction(params: RunPostTurnExtractionParams): number {
  if (!params.memoryEnabled || params.alreadySavedThisTurn) return 0;
  const candidates = extractDurableMemoryCandidates(params.userText, params.inheritAccountMemory);
  if (candidates.length === 0) return 0;

  let persisted = 0;
  const now = params.now ?? Date.now();
  const space = params.space;
  for (const candidate of candidates) {
    if (space) {
      try {
        space.check();
      } catch {
        return persisted;
      }
      try {
        space.memory.saveSpace(space.view, {
          category: candidate.category,
          key: candidate.key,
          content: candidate.content,
          tags: candidate.tags,
          pinned: candidate.pinned,
          source: "auto",
          actor: "ai",
          maxPerScope: params.maxBotMemories,
          now,
        });
        persisted++;
      } catch {
        // Locked entry, secret filter, or limit exceeded: silently skip in async background pass
      }
      continue;
    }
    if (!params.store) return persisted;
    try {
      params.store.upsert({
        scope: candidate.scope,
        accountId: params.accountId,
        botId: candidate.scope === "bot" ? params.botId : undefined,
        category: candidate.category,
        key: candidate.key,
        content: candidate.content,
        tags: candidate.tags,
        pinned: candidate.pinned,
        source: "auto",
        confidence: 75,
        actor: "ai",
        maxPerScope:
          candidate.scope === "account" ? params.maxAccountMemories : params.maxBotMemories,
        now,
      });
      persisted++;
    } catch {
      // Locked entry, secret filter, or limit exceeded: silently skip in async background pass
    }
  }
  return persisted;
}
