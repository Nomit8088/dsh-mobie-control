export type KnowledgeAction = "read" | "sync" | "write" | "manage";
export type KnowledgeProvider = "obsidian" | "notion";

export interface KnowledgeBinding {
  readonly platformId: string;
  readonly nodeId: string;
  readonly accountId: string;
  readonly botId: string;
  readonly spaceId: string;
  readonly libraryId: string;
  readonly provider: KnowledgeProvider;
  readonly connectionId: string;
  readonly connectionRevision: number;
  readonly policyRevision: number;
  readonly bindingRevision: number;
  readonly enabled: boolean;
  readonly connected: boolean;
  readonly actions: readonly KnowledgeAction[];
}

/** Node-owned lookup for the original turn. Never deserialize this context from tool arguments. */
export type KnowledgeSession = () => {
  readonly threadId: string;
  readonly sessionId: string;
  readonly scopeRevision: number;
  readonly platformId: string;
  readonly nodeId: string;
  readonly accountId: string;
  readonly botId: string;
  readonly spaceId: string;
  readonly private: boolean;
  readonly owner: boolean;
  readonly capability: boolean;
  readonly connectors: boolean;
  /** Stamped only by the node after negotiating hub access with the private owner. */
  readonly hub?: true;
  readonly intranet?: boolean;
  readonly hostIds?: readonly string[];
  readonly bindings: readonly KnowledgeBinding[];
} | undefined;

function id(value: string) {
  return typeof value === "string" && value.length > 0 && value.length <= 256 && value.trim() === value;
}

function revision(value: number) {
  return Number.isSafeInteger(value) && value > 0;
}

export function authorizeKnowledge(current: KnowledgeSession, libraryId: string, provider: KnowledgeProvider, action: KnowledgeAction) {
  function resolve() {
    const session = current();
    if (!session || session.private !== true || session.capability !== true || session.connectors !== true ||
        !id(session.threadId) || !id(session.sessionId) || !revision(session.scopeRevision) || !Array.isArray(session.bindings) ||
        !(provider === "obsidian" ? (session.hub && session.owner ? ["read", "sync", "manage", "write"] : ["read", "sync"])
          : provider === "notion" ? ["manage", "read", "write"] : []).includes(action)) {
      throw new Error("scope/denied");
    }
    if (provider === "notion" && session.owner !== true) throw new Error("scope/denied");
    const matches = session.bindings.filter(item => item.libraryId === libraryId);
    const binding: KnowledgeBinding | undefined = matches[0];
    if (!binding || matches.length !== 1 || binding.provider !== provider ||
        ![binding.platformId, binding.nodeId, binding.accountId, binding.botId, binding.spaceId, libraryId, binding.connectionId].every(id) ||
        binding.platformId !== session.platformId || binding.nodeId !== session.nodeId ||
        binding.accountId !== session.accountId || binding.botId !== session.botId || binding.spaceId !== session.spaceId ||
        ![binding.bindingRevision, binding.policyRevision, binding.connectionRevision].every(revision) ||
        binding.enabled !== true || (action !== "manage" && binding.connected !== true) ||
        !Array.isArray(binding.actions) || !binding.actions.includes(action)) throw new Error("scope/denied");
    const key = JSON.stringify([binding.platformId, binding.nodeId, binding.accountId, binding.botId, binding.spaceId, libraryId, provider,
      binding.connectionId, binding.connectionRevision, binding.bindingRevision, binding.policyRevision]);
    return { key, turn: JSON.stringify([session.sessionId, session.threadId, session.scopeRevision]) };
  }
  const initial = resolve();
  return {
    key: initial.key,
    turn: initial.turn,
    check() {
      const active = resolve();
      if (active.key !== initial.key || active.turn !== initial.turn) throw new Error("scope/denied");
    },
  };
}
