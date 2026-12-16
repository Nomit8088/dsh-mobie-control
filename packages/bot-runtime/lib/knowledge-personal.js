import { KnowledgeNotion } from "./knowledge-notion.js";
import { authorizeKnowledge } from "./knowledge-scope.js";
/** Isolated owner session. The management handle never enters the model's tool set. */
export function personalKnowledge(current, libraryId, upstream) {
    const owner = authorizeKnowledge(current, libraryId, "notion", "manage");
    function requireAction(action) {
        const live = authorizeKnowledge(current, libraryId, "notion", action);
        if (live.key !== owner.key || live.turn !== owner.turn)
            throw new Error("scope/denied");
    }
    const connection = new KnowledgeNotion({
        upstream, manage: owner.check, read: () => requireAction("read"), write: () => requireAction("write"),
    });
    return {
        connection,
        tools() {
            if (!connection.ready)
                return {};
            const check = connection.captureRead();
            return {
                knowledge_search: async (query) => {
                    check();
                    return connection.search(query);
                },
                knowledge_read: async (id) => {
                    check();
                    return connection.readPage(id);
                },
            };
        },
    };
}
