import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { renderConversationMarkdown } from "../src/chat/conversation-export.ts";

const expoStub = "data:text/javascript," + encodeURIComponent(`
  export const File = class {};
  export const FileMode = {};
  export const Paths = {};
  export const Directory = { pickDirectoryAsync: () => globalThis.conversationPicker() };
`);
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "expo-file-system") return { url: expoStub, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
const { saveBytesToPhone } = await import("../src/preview/save-to-phone.ts");
hooks.deregister();

test("Markdown uses the selected folder and rechecks the originating conversation", async (t) => {
  const actions = [];
  globalThis.conversationPicker = async () => {
    actions.push("picker");
    return {
      createFile(name, mimeType) {
        actions.push({ name, mimeType });
        return { write: (bytes) => actions.push(bytes) };
      },
    };
  };
  t.after(() => { delete globalThis.conversationPicker; });
  const preview = renderConversationMarkdown({ hasMore: false, items: [{ kind: "user", id: "u", seq: 1, time: 0, text: "你好 🐋" }] });
  assert.equal(preview.status, "ready");
  const bytes = new TextEncoder().encode(preview.markdown);
  assert.equal(await saveBytesToPhone("聊天.md", bytes, "text/markdown", () => false), false);
  assert.deepEqual(actions, ["picker"]);
  assert.equal(await saveBytesToPhone("聊天.md", bytes, "text/markdown", () => true), true);
  assert.deepEqual(actions, ["picker", "picker", { name: "聊天.md", mimeType: "text/markdown" }, bytes]);
});
