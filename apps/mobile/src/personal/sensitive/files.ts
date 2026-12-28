import {
  base64Decode, base64Encode, DEFAULT_LIMITS, isPersonalKey, platformExact, platformInteger,
  type DeliverableTarget, type FileReadValue, type FileStatValue,
} from "@dsh-mobile/protocol";
import { previewMode, renderByteLimit } from "../../preview/model.ts";
import type { FileHandle } from "expo-file-system";
import type { PersonalClient } from "../access.ts";

type Metadata = Required<Pick<FileStatValue, "name" | "bytes" | "kind" | "version" | "previewable" | "inWorkspace">>;
export type PersonalFile = Readonly<DeliverableTarget & Metadata>;
type FilePage = { sessionId: string; truncated: boolean; items: PersonalFile[] };
type Range = Omit<FileReadValue, "path">;
type Writer = Pick<FileHandle, "writeBytes" | "close">;
export type PersonalDestination = {
  stage(): Writer & Pick<FileHandle, "size" | "offset" | "readBytes">;
  create(): { open(): Writer; delete(): void };
};
const conflict = () => new Error("file/conflict");
const metadata = {
  name: (v: unknown) => typeof v === "string" && v.trim() === v && v.length > 0 && v.length <= 255 && v !== "." && v !== ".."
    && !/[/\\:\p{Cc}\p{Cs}\p{Cf}]/u.test(v),
  bytes: (v: unknown) => platformInteger(v) && (v as number) <= DEFAULT_LIMITS.fileMaxBytes,
  version: isPersonalKey, inWorkspace: (v: unknown) => v === true, previewable: (v: unknown) => typeof v === "boolean",
  kind: (v: unknown) => v === "text" || v === "binary" || v === "unknown",
};

export function personalPreviewMode(file: PersonalFile) {
  if (!file.previewable || file.bytes > DEFAULT_LIMITS.filePreviewMaxBytes || file.kind !== "text") return null;
  const mode = previewMode(file.name, file.kind);
  if (file.bytes > renderByteLimit(mode) || mode === "download" || mode === "office" || mode === "pdf") return null;
  return mode === "text" ? "code" : mode;
}

/** The file list, handles and output all expire with the selected subscription. */
export class PersonalFiles {
  private readonly client: PersonalClient;
  private readonly sessionId: string;
  private readonly current: () => boolean;
  private readonly entries = new Set<PersonalFile>();
  private generation = 0;
  private reading?: PersonalFile;
  private saving = false;

  constructor(client: PersonalClient, sessionId: string, current: () => boolean) {
    this.client = client;
    this.sessionId = sessionId;
    this.current = current;
  }

  private check(generation: number, file?: PersonalFile) {
    this.client.check();
    if (!this.current() || this.generation !== generation || file && !this.entries.has(file)) throw conflict();
  }

  cancel() {
    this.generation++;
    const file = this.reading;
    this.reading = undefined;
    if (file && this.current()) {
      const { seq, index } = file;
      void this.client.read("file/read/abort", { sessionId: this.sessionId, target: { seq, index } }).catch(() => {});
    }
  }

  async list() {
    this.cancel();
    this.entries.clear();
    const generation = this.generation;
    this.check(generation);
    const page = await this.client.read("file/list", { sessionId: this.sessionId }) as FilePage;
    this.check(generation);
    if (!platformExact(page, { sessionId: v => v === this.sessionId, items: Array.isArray, truncated: v => typeof v === "boolean" })
      || page.items.length > DEFAULT_LIMITS.fileListMaxItems) throw conflict();
    const seen = new Set<string>();
    const items = page.items.map(item => {
      if (!platformExact(item, { ...metadata, seq: platformInteger, index: platformInteger })) throw conflict();
      const key = JSON.stringify([item.seq, item.index]);
      if (seen.has(key)) throw conflict();
      seen.add(key);
      return Object.freeze({ ...item });
    });
    for (const item of items) this.entries.add(item);
    return { items, truncated: page.truncated };
  }

  private async verify(file: PersonalFile, generation: number) {
    this.check(generation, file);
    const { seq, index, ...expected } = file;
    const stat = await this.client.read("file/stat", { sessionId: this.sessionId, target: { seq, index } }) as Metadata;
    this.check(generation, file);
    if (!platformExact(stat, metadata) || Object.entries(expected).some(([k, v]) => stat[k as keyof Metadata] !== v)) throw conflict();
  }

  private async read(file: PersonalFile, generation: number, purpose: "preview" | "download",
    consume: (chunk: Uint8Array, offset: number) => void | Promise<void>) {
    await this.verify(file, generation);
    this.check(generation, file);
    const { seq, index, version, bytes, kind } = file;
    const target = { seq, index };
    const length = Math.min(DEFAULT_LIMITS.fileReadChunkBytes, Math.floor((this.client.context.limits.maxFrameBytes - 512) / 4) * 3);
    if (!Number.isSafeInteger(length) || length < 1) throw conflict();
    this.reading = file;
    try {
      for (let offset = 0; offset < bytes;) {
        this.check(generation, file);
        const range = await this.client.read("file/read", { sessionId: this.sessionId, target, offset, length,
          expectedVersion: version, purpose }) as Range;
        this.check(generation, file);
        if (!platformExact(range, { offset: n => n === offset, length: platformInteger, data: v => typeof v === "string",
          bytes: n => n === bytes, version: v => v === version, kind: v => v === kind, eof: v => typeof v === "boolean" })
          || range.length !== Math.min(length, bytes - offset) || range.eof !== (offset + range.length === bytes)
          || range.data.length !== Math.ceil(range.length / 3) * 4) throw conflict();
        const chunk = base64Decode(range.data);
        if (chunk.length !== range.length || base64Encode(chunk) !== range.data) throw conflict();
        await consume(chunk, offset);
        offset += chunk.length;
      }
      await this.verify(file, generation);
    } catch (error) {
      if (generation === this.generation) this.cancel();
      throw error;
    } finally { if (generation === this.generation) this.reading = undefined; }
  }

  async preview(file: PersonalFile) {
    this.cancel();
    const generation = this.generation;
    this.check(generation, file);
    const mode = personalPreviewMode(file);
    if (!mode) throw new Error("capability/unavailable");
    const bytes = new Uint8Array(file.bytes);
    await this.read(file, generation, "preview", (chunk, offset) => bytes.set(chunk, offset));
    this.check(generation, file);
    return { mode, bytes, name: file.name };
  }

  savingCount() { return Number(this.saving); }

  async save(file: PersonalFile, choose: () => Promise<PersonalDestination>) {
    if (this.saving) throw conflict();
    this.saving = true;
    try { await this.exportFile(file, choose); }
    finally { this.saving = false; }
  }

  private async exportFile(file: PersonalFile, choose: () => Promise<PersonalDestination>) {
    this.cancel();
    const generation = this.generation;
    await this.verify(file, generation);
    this.check(generation, file);
    const destination = await choose();
    this.check(generation, file);
    const stage = destination.stage();
    let closed = false;
    try {
      // Re-read after the picker. No public document until every range and the final stat agree.
      await this.read(file, generation, "download", (chunk, offset) => {
        if (stage.offset !== offset) throw conflict();
        return stage.writeBytes(chunk);
      });
      this.check(generation, file);
      if (stage.size !== file.bytes || stage.offset !== file.bytes) throw conflict();
      stage.offset = 0;
      if (stage.offset !== 0) throw conflict();
      const document = destination.create();
      try {
        const output = document.open();
        try {
          for (let offset = 0; offset < file.bytes;) {
            this.check(generation, file);
            const length = Math.min(DEFAULT_LIMITS.fileReadChunkBytes, file.bytes - offset);
            const chunk = await stage.readBytes(length);
            this.check(generation, file);
            if (chunk.length !== length || stage.offset !== offset + length) throw conflict();
            await output.writeBytes(chunk);
            offset += length;
          }
        } finally { output.close(); }
        closed = true;
        stage.close();
        await this.verify(file, generation);
        this.check(generation, file);
      } catch (error) {
        try { document.delete(); } catch { throw new Error("file/cleanup-unknown"); }
        throw error;
      }
    } finally {
      if (!closed) { try { stage.close(); } catch { /* Preserve the original failure, especially an uncertain public copy. */ } }
    }
  }
}
