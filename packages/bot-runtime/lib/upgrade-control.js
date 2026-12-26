import { timingSafeEqual } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
function readControlFile(path, secret = false) {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > 128 || (secret && process.platform !== "win32" && (stat.mode & 0o137))) {
        throw new Error("Invalid upgrade control file");
    }
    const value = readFileSync(path, "utf8").replace(/\r?\n$/, "");
    // Even an out-of-band gate edit cannot activate a candidate during restore.
    if (!secret && value === "serving" && lstatSync(join(dirname(path), "isolation.lock"), { throwIfNoEntry: false }))
        return "blocked";
    return value;
}
async function command(req) {
    if (req.headers["content-type"]?.split(";")[0] !== "application/json")
        return;
    let text = "";
    for await (const chunk of req) {
        if (text.length + chunk.length > 512)
            return;
        text += chunk.toString("utf8");
    }
    const body = JSON.parse(text);
    if (typeof body?.operationId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(body.operationId))
        return;
    const drain = req.url === "/internal/upgrade/drain";
    if (Object.keys(body).some(key => key !== "operationId" && !(drain && key === "timeoutMs")))
        return;
    const { operationId, timeoutMs = 60_000 } = body;
    if (Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 300_000)
        return { operationId, timeoutMs };
}
/** Only the host can replace the gate. A restarted draining process cannot attest to the previous process's work. */
export class UpgradeControl {
    #authorization;
    #server = createServer({ maxHeaderSize: 4096, requestTimeout: 5000 }, (req, res) => {
        void this.handle(req, res).catch(() => { res.writeHead(500).end(); });
    });
    #state = "starting";
    #operation;
    #result;
    #snapshot;
    #hooks;
    #file;
    #initial;
    constructor(file) {
        if (!isAbsolute(file))
            throw new Error("Expected absolute upgrade gate path");
        this.#file = file;
        this.#initial = readControlFile(file);
        if (!["serving", "isolated", "draining"].includes(this.#initial))
            throw new Error("Invalid upgrade gate");
        const token = readControlFile(join(dirname(file), "token"), true);
        if (token.length !== 43 || Buffer.from(token, "base64url").toString("base64url") !== token)
            throw new Error("Invalid upgrade token");
        this.#authorization = Buffer.from(`Bearer ${token}`);
    }
    get serving() {
        if (this.#state !== "serving")
            return false;
        // Fence new work even if the host crashed between publishing the marker and sending POST.
        try {
            return readControlFile(this.#file) === "serving";
        }
        catch {
            return false;
        }
    }
    async start(hooks, port = 17991) {
        this.#hooks = hooks;
        await new Promise((resolve, reject) => {
            this.#server.once("error", reject);
            this.#server.listen(port, "0.0.0.0", () => {
                this.#server.off("error", reject);
                resolve();
            });
        });
        if (this.#initial === "serving" && readControlFile(this.#file) === "serving")
            await this.activate();
        else
            this.#state = this.#initial === "isolated" ? "isolated" : "failed";
        return this.#server.address();
    }
    close() {
        this.#state = "failed";
        this.#server.close();
        this.#server.closeAllConnections();
    }
    async activate() {
        this.#state = "starting";
        try {
            await this.#hooks.activate();
            if (readControlFile(this.#file) !== "serving")
                throw new Error("Upgrade gate changed during startup");
            this.#state = "serving";
        }
        catch (error) {
            this.#state = "failed";
            throw error;
        }
    }
    async drain(timeoutMs) {
        const deadline = performance.now() + timeoutMs;
        try {
            while (this.#state === "draining" && readControlFile(this.#file) === "draining") {
                const sample = this.#hooks.sample();
                const remaining = deadline - performance.now();
                if (remaining <= 0)
                    return 409;
                if (sample.busy === false && sample.health === "healthy" && sample.actualReference) {
                    // No yield between the last idle check and closing business ingress.
                    this.#snapshot = sample;
                    await this.#hooks.quiesce();
                    if (readControlFile(this.#file) !== "draining")
                        break;
                    this.#state = "drained";
                    return 200;
                }
                await delay(Math.min(100, remaining));
            }
        }
        catch { /* A partial shutdown is never safe to resume or snapshot. */ }
        this.#state = "failed";
        return 503;
    }
    async run(path, id, timeoutMs) {
        const gate = readControlFile(this.#file);
        if (path === "/internal/upgrade/drain") {
            if (gate !== "draining")
                return 409;
            if (this.#operation === id && this.#result)
                return this.#result;
            if (this.#state !== "serving")
                return 409;
            this.#state = "draining";
            this.#operation = id;
            return this.#result = this.drain(timeoutMs);
        }
        if (gate !== "serving")
            return 409;
        if (this.#state === "isolated") {
            this.#operation = id;
            await this.activate();
        }
        else if (this.#operation !== id)
            return 409;
        else if (this.#state === "draining" && await this.#result === 409 && readControlFile(this.#file) === "serving") {
            this.#state = "serving";
        }
        return this.serving ? 200 : 409;
    }
    async handle(req, res) {
        res.setHeader("Cache-Control", "no-store");
        const auth = Buffer.from(req.headers.authorization ?? "");
        if (Object.keys(req.headers).some(key => /^(?:forwarded|x-forwarded(?:-|$)|x-real-ip|via|origin$)/.test(key))
            || req.headersDistinct.authorization?.length !== 1 || auth.length !== this.#authorization.length
            || !timingSafeEqual(auth, this.#authorization))
            return res.writeHead(403).end();
        let code = 200;
        if (req.method === "POST" && (req.url === "/internal/upgrade/drain" || req.url === "/internal/upgrade/resume")) {
            const body = await command(req).catch(() => undefined);
            if (!body)
                return res.writeHead(400).end();
            code = await this.run(req.url, body.operationId, body.timeoutMs);
        }
        else if (req.method !== "GET" || req.url !== "/internal/upgrade/status")
            return res.writeHead(404).end();
        const sample = this.#snapshot ?? this.#hooks.sample();
        res.writeHead(code, { "Content-Type": "application/json" }).end(JSON.stringify({
            ...sample, state: this.#state, operationId: this.#operation, buildReference: sample.actualReference,
            ...(this.#state === "failed" ? { health: "unhealthy", busy: null } : {}),
        }));
    }
}
