#!/usr/bin/env node
/**
 * attachments (S14/S15): REAL App ProtocolConnection + REAL bridge/dsh.
 *
 * Covers the mobile/v1 attachment wire path end to end:
 *   hello_ok caps/limits -> attachment/begin (idempotent resume) ->
 *   attachment/chunk (ordered, duplicate-tolerant) -> attachment/commit ->
 *   session/send with text+file content -> durable user/message carries the
 *   resolved file reference; a retry with the same requestId is a duplicate.
 *
 * Also proves the staging scope: a second paired phone cannot commit the first
 * phone's uploadId. Image content is uploaded/committed too; its prompt
 * admission is asserted as "accepted OR model does not support images", because
 * this e2e host may be configured with a text-only model (the bridge unit suite
 * covers the image -> base64 prompt shape deterministically).
 */
import { Buffer } from 'node:buffer';

import {
  FrameTap,
  newRequestId,
  createSession,
  waitUntil,
  evidence,
} from '../lib/wire.mjs';

const FILE_NAME = 'e2e-attachment.txt';
const FILE_BYTES = Buffer.from(
  Array.from({ length: 240 * 1024 }, (_, index) => String.fromCharCode(97 + ((index * 17) % 26))).join(''),
  'utf8',
);
const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function chunkBase64(bytes, offset, size) {
  return bytes.subarray(offset, Math.min(offset + size, bytes.length)).toString('base64');
}

async function upload(connection, { uploadId, sessionId, kind, name, mediaType, bytes }) {
  const begin = await connection.attachmentBegin({
    uploadId,
    sessionId,
    kind,
    ...(name === undefined ? {} : { name }),
    ...(mediaType === undefined ? {} : { mediaType }),
    byteLength: bytes.length,
  });
  let received = begin.received;
  let nextIndex = begin.nextIndex;
  while (received < bytes.length) {
    const size = Math.min(begin.chunkBytes, bytes.length - received);
    const value = await connection.attachmentChunk({
      uploadId,
      index: nextIndex,
      data: chunkBase64(bytes, received, size),
    });
    received = value.received;
    nextIndex = value.nextIndex;
  }
  const committed = await connection.attachmentCommit({ uploadId });
  return { begin, committed };
}

export default {
  id: 'attachments',
  name: 'attachment begin/chunk/commit + session/send file content + scope + duplicate retry',
  stage: 2,
  needs: { hosts: 1, app: true, llm: true },
  async run(ctx) {
    const phone = await ctx.newPhone(0, 'phone-attachments');
    const tap = new FrameTap();
    const connection = ctx.openConnection(phone, { onFrame: tap.onFrame });
    const hello = await connection.connect();
    ctx.assertStep(
      'attach/capability',
      hello && Array.isArray(hello.caps) && hello.caps.includes('attachment'),
      'hello_ok advertises the attachment capability',
    );
    ctx.assertStep(
      'attach/limits',
      hello && hello.limits &&
        Number.isSafeInteger(hello.limits.attachmentMaxBytes) && hello.limits.attachmentMaxBytes > 0 &&
        Number.isSafeInteger(hello.limits.attachmentChunkBytes) && hello.limits.attachmentChunkBytes > 0 &&
        Number.isSafeInteger(hello.limits.attachmentMaxCount) && hello.limits.attachmentMaxCount > 0 &&
        Number.isSafeInteger(hello.limits.attachmentTtlMs) && hello.limits.attachmentTtlMs > 0,
      'hello_ok announces attachment limits: max=' + (hello && hello.limits && hello.limits.attachmentMaxBytes) +
        ' chunk=' + (hello && hello.limits && hello.limits.attachmentChunkBytes) +
        ' count=' + (hello && hello.limits && hello.limits.attachmentMaxCount),
    );

    const sessionId = await createSession(connection, ctx.workspaceDir, 'attach');
    const sub = await connection.subscribe(sessionId);
    const uploadId = 'u_e2e_' + newRequestId('attach').replace(/[^A-Za-z0-9_-]/g, '');
    const firstChunkSize = 1024;
    const firstBegin = await connection.attachmentBegin({
      uploadId,
      sessionId,
      kind: 'file',
      name: FILE_NAME,
      byteLength: FILE_BYTES.length,
    });
    ctx.assertStep(
      'attach/begin',
      firstBegin.uploadId === uploadId && firstBegin.received === 0 && firstBegin.nextIndex === 0 &&
        firstBegin.chunkBytes > 0 && firstBegin.chunkBytes <= hello.limits.attachmentChunkBytes &&
        firstBegin.expiresAt > Date.now(),
      'attachment/begin staged 0/' + FILE_BYTES.length + ' bytes, chunkBytes=' + firstBegin.chunkBytes,
    );

    // first chunk, then an idempotent re-begin must resume at 1/nextIndex=1
    const firstChunk = await connection.attachmentChunk({
      uploadId,
      index: 0,
      data: chunkBase64(FILE_BYTES, 0, firstChunkSize),
    });
    const resumedBegin = await connection.attachmentBegin({
      uploadId,
      sessionId,
      kind: 'file',
      name: FILE_NAME,
      byteLength: FILE_BYTES.length,
    });
    ctx.assertStep(
      'attach/resume',
      resumedBegin.received === firstChunkSize && resumedBegin.nextIndex === 1,
      'repeated attachment/begin resumed at ' + resumedBegin.received + '/' + FILE_BYTES.length + ' (nextIndex=' + resumedBegin.nextIndex + ')',
    );

    // out-of-order index is rejected without losing staged progress
    const skipped = await connection
      .attachmentChunk({ uploadId, index: 5, data: Buffer.from('x').toString('base64') })
      .then(() => ({ ok: true }), (error) => ({ ok: false, code: error.code }));
    ctx.assertStep(
      'attach/ordered',
      skipped.ok === false && skipped.code === 'attachment/invalid-chunk',
      'out-of-order chunk rejected with attachment/invalid-chunk (got ' + JSON.stringify(skipped) + ')',
    );

    // finish the remaining chunks and commit
    let received = firstChunk.received;
    let nextIndex = firstChunk.nextIndex;
    while (received < FILE_BYTES.length) {
      const size = Math.min(firstBegin.chunkBytes, FILE_BYTES.length - received);
      const value = await connection.attachmentChunk({
        uploadId,
        index: nextIndex,
        data: chunkBase64(FILE_BYTES, received, size),
      });
      received = value.received;
      nextIndex = value.nextIndex;
    }
    const committed = await connection.attachmentCommit({ uploadId });
    ctx.assertStep(
      'attach/commit',
      committed.attachmentId.startsWith('att_') && committed.kind === 'file' &&
        committed.name === FILE_NAME && committed.byteLength === FILE_BYTES.length,
      'attachment/commit returned ' + committed.attachmentId + ' kind=' + committed.kind + ' bytes=' + committed.byteLength,
    );
    const repeatCommit = await connection.attachmentCommit({ uploadId });
    ctx.assertStep(
      'attach/commit-idempotent',
      repeatCommit.attachmentId === committed.attachmentId,
      'repeated attachment/commit returned the same attachmentId',
    );

    // a second paired phone must not be able to commit the first phone's upload
    const otherPhone = await ctx.newPhone(0, 'phone-attachments-other');
    const otherConnection = ctx.openConnection(otherPhone);
    await otherConnection.connect();
    const foreignCommit = await otherConnection
      .attachmentCommit({ uploadId })
      .then(() => ({ ok: true }), (error) => ({ ok: false, code: error.code }));
    ctx.assertStep(
      'attach/scope',
      foreignCommit.ok === false && foreignCommit.code === 'attachment/not-found',
      'another device cannot commit this uploadId (got ' + JSON.stringify(foreignCommit) + ')',
    );
    otherConnection.close();

    // prompt with text + staged file; the durable user message must carry it
    const requestId = newRequestId('attach-file');
    const content = [
      { type: 'text', text: 'E2E attachment probe: this is an automated check. Do not use tools.' },
      { type: 'file', attachmentId: committed.attachmentId },
    ];
    const sent = await connection.send(sessionId, requestId, content, 'queue');
    ctx.assertStep('attach/send', sent && sent.accepted === true, 'session/send accepted text+file content');

    const userMessage = await tap.waitFor(
      (frame) =>
        frame.t === 'event' &&
        frame.event &&
        frame.event.type === 'user/message' &&
        frame.event.data &&
        frame.event.data.source &&
        frame.event.data.source.rpcId === requestId,
      20_000,
      'durable user/message for the attachment prompt',
    );
    const message = userMessage.event.data.message ?? userMessage.event.data;
    const blocks = Array.isArray(message.content) ? message.content : [];
    const fileBlock = blocks.find((block) => block && block.type === 'file');
    ctx.assertStep(
      'attach/durable-file',
      fileBlock !== undefined &&
        fileBlock.attachment &&
        fileBlock.attachment.name === FILE_NAME &&
        fileBlock.attachment.bytes === FILE_BYTES.length &&
        blocks.some((block) => block.type === 'text' && String(block.text || '').includes('E2E attachment probe')),
      'durable user/message contains the file reference (name=' + FILE_NAME + ', bytes=' + FILE_BYTES.length + ') and the text part',
    );

    // same requestId + same content is a duplicate acceptance, not a second message
    const duplicate = await connection.send(sessionId, requestId, content, 'queue');
    ctx.assertStep(
      'attach/send-duplicate',
      duplicate && duplicate.accepted === true && duplicate.duplicate === true,
      'retrying the same requestId/content is acknowledged as a duplicate',
    );

    // image staging + admission (text-only hosts may reject at prompt time)
    const imageUploadId = 'u_e2e_' + newRequestId('img').replace(/[^A-Za-z0-9_-]/g, '');
    const image = await upload(connection, {
      uploadId: imageUploadId,
      sessionId,
      kind: 'image',
      name: 'e2e-1x1.png',
      mediaType: 'image/png',
      bytes: ONE_PIXEL_PNG,
    });
    ctx.assertStep(
      'attach/image-commit',
      image.committed.attachmentId.startsWith('att_') && image.committed.kind === 'image' && image.committed.mediaType === 'image/png',
      'image bytes staged+committed (' + image.committed.attachmentId + ', ' + image.committed.byteLength + ' bytes)',
    );
    const imageRequestId = newRequestId('attach-image');
    const imageAdmission = await connection
      .send(sessionId, imageRequestId, [
        { type: 'text', text: 'Automated image attachment probe. Reply briefly.' },
        { type: 'image', attachmentId: image.committed.attachmentId },
      ], 'queue')
      .then((value) => ({ ok: true, value }), (error) => ({ ok: false, code: error.code, reason: error.wire && error.wire.details && error.wire.details.reason }));
    const imageAccepted = imageAdmission.ok === true || imageAdmission.code === 'session/attachment-invalid';
    ctx.assertStep(
      'attach/image-admission',
      imageAccepted,
      imageAdmission.ok === true
        ? 'image prompt accepted by the host'
        : 'image prompt rejected by DSH model capability (' + JSON.stringify(imageAdmission) + ') — acceptable on a text-only host',
    );

    evidence('attachments: summary', {
      sessionId,
      fileAttachmentId: committed.attachmentId,
      fileBytes: FILE_BYTES.length,
      imageAttachmentId: image.committed.attachmentId,
      imageBytes: ONE_PIXEL_PNG.length,
      duplicate: duplicate.duplicate === true,
      imageAdmission,
    });

    await connection.unsubscribe(sub.subId);
    connection.close();
    return {
      sessionId,
      fileAttachmentId: committed.attachmentId,
      fileBytes: FILE_BYTES.length,
      imageAttachmentId: image.committed.attachmentId,
      duplicate: duplicate.duplicate === true,
      imageAdmission,
    };
  },
};
