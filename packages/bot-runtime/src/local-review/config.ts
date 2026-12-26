import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { dirname, join } from "node:path";
import { BOT_LOCAL_REVIEW_MAX_MODELS, isBotNodeId, isBotReviewerKey, isBotReviewLabel } from "@dsh-mobile/protocol";
import { z } from "zod";

export const identity = z.strictObject({
  key: z.string().refine(isBotReviewerKey), version: z.string().refine(isBotReviewLabel),
  model: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_./:+-]{0,159}$/).refine(id => !id.includes("..") && !id.includes("//")),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
const model = identity.extend({ name: z.string().refine(isBotReviewLabel) });
const config = z.strictObject({
  schemaVersion: z.literal(1), nodeId: z.string().refine(isBotNodeId),
  engine: z.enum(["ollama", "llama.cpp"]), target: z.enum(["host", "loopback"]), port: z.int().min(1).max(65535),
  models: z.array(model).min(1).max(BOT_LOCAL_REVIEW_MAX_MODELS),
});
export type ReviewModel = z.infer<typeof model>;
export type ReviewConfig = z.infer<typeof config> & { token: Buffer; digest: string };

// Count object members before and after parsing, including escaped or repeated key names.
export function parseJson(text: string): unknown {
  const value: unknown = JSON.parse(text);
  const members = (raw: string) => raw.replace(/"(?:[^"\\]|\\.)*"/g, "").split(":").length;
  if (members(text) !== members(JSON.stringify(value))) throw new Error("duplicate field");
  return value;
}

function readRestricted(path: string, limit: number): string {
  const file = lstatSync(path);
  if (!file.isFile()) throw new Error("not a file");
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const s = fstatSync(fd);
    if (!s.isFile() || s.nlink !== 1 || file.dev !== s.dev || file.ino !== s.ino || s.size < 1 || s.size > limit) throw new Error("unsafe file");
    if (process.getuid && ((s.uid !== 0 && s.uid !== process.getuid()) || ![0o400, 0o440, 0o600, 0o640].includes(s.mode & 0o7777)
      || ((s.mode & 0o040) !== 0 && s.gid !== process.getgid?.()))) throw new Error("unsafe mode");
    const bytes = Buffer.alloc(s.size + 1);
    if (readSync(fd, bytes) !== s.size) throw new Error("file changed");
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, s.size));
  } finally { closeSync(fd); }
}

export function readConfig(path: string, nodeId: string): ReviewConfig | "absent" | "invalid_config" {
  const dir = dirname(path);
  let raw: string;
  try {
    const parent = lstatSync(dir);
    if (!parent.isDirectory() || (process.getuid && ((parent.mode & 0o022) || (parent.uid !== 0 && parent.uid !== process.getuid())))) return "invalid_config";
    raw = readRestricted(path, 16 * 1024);
  } catch (e) { return (e as NodeJS.ErrnoException).code === "ENOENT" ? "absent" : "invalid_config"; }
  try {
    const data = config.parse(parseJson(raw));
    if (data.nodeId !== nodeId || new Set(data.models.map(m => m.key)).size !== data.models.length) return "invalid_config";
    for (const { key, model, version, sha256 } of data.models) {
      const binding = JSON.stringify([nodeId, data.engine, data.target, data.port, model, version, sha256]);
      if (key !== `lr_${createHash("sha256").update(binding).digest("hex").slice(0, 32)}`) return "invalid_config";
    }
    const secret = readRestricted(join(dir, "review.token"), 65);
    if (!/^[0-9a-f]{64}\n?$/.test(secret)) return "invalid_config";
    const token = Buffer.from(secret, "hex");
    return { ...data, token, digest: createHash("sha256").update(raw).update(token).digest("hex") };
  } catch { return "invalid_config"; }
}
