import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, rename, rm, unlink, writeFile } from "node:fs/promises";
import { request as http } from "node:http";
import { request as https } from "node:https";
import { extname, join, resolve } from "node:path";
import { browserUrl, pinnedAddress } from "./browser-egress.js";
import { ComputerError } from "./types.js";
const limit = 32 * 1024 * 1024;
const mime = new Map(Object.entries({
    ".pdf": "application/pdf", ".csv": "text/csv", ".txt": "text/plain", ".json": "application/json",
    ".md": "text/markdown", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
}));
export function invalid(reason) { throw new ComputerError("computer/invalid-argument", reason); }
export function fileType(name) {
    if (name.startsWith(".") || /[\\/:\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(name) || Buffer.byteLength(name) > 255) {
        invalid("Invalid browser file name");
    }
    return mime.get(extname(name).toLowerCase()) ?? invalid("Unsupported browser file type");
}
export function ownerKey(owner) {
    return createHash("sha256").update(JSON.stringify([owner.accountId, owner.botId])).digest("hex");
}
async function directory(path) {
    await mkdir(path, { recursive: true, mode: 0o700 });
    if (!(await lstat(path)).isDirectory() || await realpath(path) !== path)
        invalid("Unsafe browser directory");
    return path;
}
export async function prepareFiles(root, key) {
    await mkdir(root, { recursive: true, mode: 0o700 });
    if (!(await lstat(root)).isDirectory())
        invalid("Unsafe browser root");
    const dir = await directory(join(await realpath(root), key));
    const profile = await directory(join(dir, "profile"));
    const uploadsDir = await directory(join(dir, "uploads"));
    const downloadsDir = await directory(join(dir, "downloads"));
    const settings = join(dir, "settings.json");
    let autoDownload = true;
    let idleMinutes = 30;
    try {
        const file = await open(settings, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
            const stat = await file.stat();
            if (!stat.isFile() || stat.size > 1024 || stat.nlink !== 1)
                invalid("Unsafe browser settings");
            const saved = JSON.parse(await file.readFile("utf8"));
            autoDownload = saved.autoDownload === true;
            if (Number.isInteger(saved.idleMinutes) && saved.idleMinutes >= 1 && saved.idleMinutes <= 120)
                idleMinutes = saved.idleMinutes;
        }
        finally {
            await file.close();
        }
    }
    catch (error) {
        if (error.code !== "ENOENT")
            throw error;
    }
    return {
        profile, uploadsDir, downloadsDir, autoDownload, idleMinutes,
        async configure(auto, idle) {
            if (typeof auto !== "boolean" || !Number.isInteger(idle) || idle < 1 || idle > 120)
                invalid("Invalid browser settings");
            await directory(dir);
            const temp = join(dir, `${randomUUID()}.tmp`);
            await writeFile(temp, JSON.stringify({ autoDownload: auto, idleMinutes: idle }), { flag: "wx", mode: 0o600 });
            await rename(temp, settings);
            this.autoDownload = auto;
            this.idleMinutes = idle;
        },
        async clear() {
            // Only this closed context's dedicated profile, never the account or uploads/downloads directories.
            if (resolve(dir, "profile") !== profile || await realpath(profile) !== profile)
                invalid("Unsafe browser profile");
            await rm(profile, { recursive: true, force: true });
            await directory(profile);
        },
        async list() {
            const entries = await readdir(await directory(downloadsDir), { withFileTypes: true });
            const files = await Promise.all(entries.filter(f => f.isFile() && !f.name.startsWith(".") && f.name.length <= 255)
                .map(async (f) => ({ name: f.name, time: (await lstat(join(downloadsDir, f.name))).mtimeMs })));
            return files.sort((a, b) => b.time - a.time).slice(0, 50).map(f => f.name);
        },
        async upload(name) {
            const mimeType = fileType(name);
            const path = join(await directory(uploadsDir), name);
            const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
            try {
                const stat = await file.stat();
                if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit || await realpath(path) !== path)
                    invalid("Unsafe upload");
                const buffer = Buffer.alloc(stat.size);
                const result = await file.read(buffer, 0, stat.size, 0);
                if (result.bytesRead !== stat.size)
                    invalid("Upload changed");
                return { name, mimeType, buffer };
            }
            finally {
                await file.close();
            }
        },
        async download(raw, name, cookie, signal) {
            fileType(name);
            const url = browserUrl(raw) ?? invalid("Invalid download URL");
            const entries = await readdir(await directory(downloadsDir), { withFileTypes: true });
            if (entries.length >= 1000)
                invalid("Too many downloads");
            const sizes = await Promise.all(entries.filter(f => f.isFile()).map(async (f) => (await lstat(join(downloadsDir, f.name))).size));
            const available = Math.min(limit, 512 * 1024 * 1024 - sizes.reduce((sum, size) => sum + size, 0));
            if (available <= 0)
                invalid("Browser downloads quota reached");
            const host = await pinnedAddress(url.hostname);
            const timeout = AbortSignal.timeout(30_000);
            const abort = signal ? AbortSignal.any([signal, timeout]) : timeout;
            abort.throwIfAborted();
            // No automatic redirect, no browser-supplied path, no process-wide HTTP agent or second DNS resolution.
            const response = await new Promise((ok, fail) => {
                const request = url.protocol === "https:" ? https : http;
                request({ host, port: url.protocol === "https:" ? 443 : 80, servername: url.hostname,
                    agent: false, path: url.pathname + url.search, signal: abort,
                    headers: { host: url.hostname, ...(cookie ? { cookie } : {}) },
                }, ok).once("error", fail).end();
            });
            const path = join(downloadsDir, name);
            let created = false;
            try {
                if (response.statusCode !== 200 || Number(response.headers["content-length"]) > available)
                    invalid("Download refused or too large");
                const type = response.headers["content-type"]?.split(";")[0].trim().toLowerCase();
                if (!type || ![fileType(name), "application/octet-stream"].includes(type))
                    invalid("Download type mismatch");
                await directory(downloadsDir);
                const file = await open(path, "wx", 0o600);
                created = true;
                let bytes = 0;
                try {
                    for await (const chunk of response) {
                        bytes += chunk.length;
                        if (bytes > available)
                            invalid("Download too large");
                        await file.writeFile(chunk);
                    }
                    abort.throwIfAborted();
                    return { fileName: name, bytes };
                }
                finally {
                    await file.close();
                }
            }
            catch (error) {
                if (created && resolve(downloadsDir, name) === path && await realpath(downloadsDir) === downloadsDir)
                    await unlink(path).catch(() => { });
                throw error;
            }
            finally {
                response.destroy();
            }
        },
    };
}
