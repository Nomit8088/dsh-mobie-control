export function fixture(provider = 'obsidian', libraryId = 'a') {
  const binding = {
    platformId: 'platform', nodeId: 'node', accountId: 'owner', botId: 'bot', spaceId: 'space', libraryId, provider,
    connectionId: `connection-${libraryId}`, connectionRevision: 1, policyRevision: 2,
    bindingRevision: 3, enabled: true, connected: true, actions: ['read', 'sync', 'write', 'manage'],
  };
  const session = {
    platformId: 'platform', nodeId: 'node', accountId: 'owner', botId: 'bot', spaceId: 'space', threadId: 'thread', sessionId: 'session', scopeRevision: 4,
    capability: true, private: true, owner: true, connectors: true, bindings: [binding],
  };
  return { session, binding, current: () => session };
}
