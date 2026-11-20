/**
 * Managed attachment upload: begin, resume from nextIndex, and abort before commit.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { base64Encode } from "@dsh-mobile/protocol";
import { AttachmentUploadError, runAttachmentUpload } from "../src/attachments/upload.ts";
import { connectShared, fixture, ok } from "./platform-business-harness.mjs";

const draft = { localId: "u_resume01", kind: "file", name: "note.txt", byteLength: 3 };
const bytes = Uint8Array.of(1, 2, 3);

function begin(nextIndex) {
  return { uploadId: draft.localId, received: nextIndex * 2, nextIndex, chunkBytes: 2, expiresAt: 9 };
}

test("upload sends every chunk from the beginning and commits", async () => {
  const calls = [];
  const uploaded = await runAttachmentUpload({
    sessionId: "S", draft, bytes, limitChunkBytes: 2,
    request: async (method, args) => {
      calls.push({ method, args });
      if (method === "attachment/begin") return begin(0);
      if (method === "attachment/chunk") return { received: 0, nextIndex: args.index + 1 };
      if (method === "attachment/commit") return { attachmentId: "att-1", kind: "file", name: "note.txt", byteLength: 3, expiresAt: 9 };
      throw new Error(method);
    },
  });
  assert.equal(uploaded.attachmentId, "att-1");
  assert.deepEqual(calls.map((call) => call.method), ["attachment/begin", "attachment/chunk", "attachment/chunk", "attachment/commit"]);
  assert.equal(calls[1].args.data, base64Encode(Uint8Array.of(1, 2)));
  assert.equal(calls[2].args.data, base64Encode(Uint8Array.of(3)));
});

test("upload resumes at nextIndex and does not resend staged bytes", async () => {
  const indexes = [];
  await runAttachmentUpload({
    sessionId: "S", draft, bytes, limitChunkBytes: 2,
    request: async (method, args) => {
      if (method === "attachment/begin") return begin(1);
      if (method === "attachment/chunk") {
        indexes.push(args.index);
        return { received: 3, nextIndex: args.index + 1 };
      }
      if (method === "attachment/commit") return { attachmentId: "att-2", kind: "file", name: "note.txt", byteLength: 3, expiresAt: 9 };
      throw new Error(method);
    },
  });
  assert.deepEqual(indexes, [1]);
});

test("abort after the first chunk tells the bridge to drop staged bytes and skips commit", async () => {
  let aborted = false;
  const methods = [];
  await assert.rejects(runAttachmentUpload({
    sessionId: "S", draft, bytes, limitChunkBytes: 2,
    isAborted: () => aborted,
    request: async (method, args) => {
      methods.push(method);
      if (method === "attachment/chunk") aborted = true;
      if (method === "attachment/begin") return begin(0);
      if (method === "attachment/chunk") return { received: 2, nextIndex: args.index + 1 };
      if (method === "attachment/abort") return {};
      throw new Error(method);
    },
  }), AttachmentUploadError);
  assert.deepEqual(methods, ["attachment/begin", "attachment/chunk", "attachment/abort"]);
});

test("a size mismatch never starts an upload", async () => {
  await assert.rejects(runAttachmentUpload({
    sessionId: "S", draft, bytes: Uint8Array.of(1), limitChunkBytes: 2,
    request: async () => { throw new Error("should not request"); },
  }), AttachmentUploadError);
});

test("the managed store uploads through the platform session and can abort", async (t) => {
  const calls = [];
  const f = fixture({ shared: true });
  const { store } = await connectShared(t, f, { rpc: ({ method, args }) => {
    calls.push({ method, args });
    switch (method) {
      case "host/info": return ok({ caps: ["session/list", "session/history", "attachment/begin", "attachment/chunk", "attachment/commit", "attachment/abort"] });
      case "session/list": return ok({ items: [{ sessionId: "S" }] });
      case "session/history": return ok({ records: [], hasMore: false });
      case "attachment/begin": return ok(begin(0));
      case "attachment/chunk": return ok({ received: 0, nextIndex: args.index + 1 });
      case "attachment/commit": return ok({ attachmentId: "att-3", kind: "file", name: "note.txt", byteLength: 3, expiresAt: 9 });
      case "attachment/abort": return ok({});
      default: throw new Error(method);
    }
  } });
  await store.openHistory("S");
  const uploaded = await store.uploadAttachment(draft, bytes);
  assert.equal(uploaded.attachmentId, "att-3");
  assert.deepEqual(calls.filter((call) => String(call.method).startsWith("attachment/")).map((call) => call.method), [
    "attachment/begin", "attachment/chunk", "attachment/chunk", "attachment/commit",
  ]);
  await store.abortAttachment(draft.localId);
  assert.equal(calls.at(-1).method, "attachment/abort");
  assert.equal(calls.at(-1).args.uploadId, draft.localId);
});
