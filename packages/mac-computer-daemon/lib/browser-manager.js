import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { browserUrl, startBrowserProxy } from "./browser-egress.js";
import { invalid, ownerKey, prepareFiles } from "./browser-files.js";
import { approvalReason, authorize, controlDigest, describe, invalidate, pageKeys, point, sendKeyboard, sendMouse, snapshot } from "./browser-page.js";
import { issueReview, navigateIssues, plainLink } from "./browser-review.js";
import { ComputerError } from "./types.js";
function visible(tab, owner) { return owner.threadId === undefined || owner.threadId === tab.thread; }
function safePage(page) {
    if (page.isClosed() || (page.url() !== "about:blank" && !browserUrl(page.url())))
        invalid("Browser page unavailable");
}
function selected(session, owner, id) {
    const requested = id ?? (owner.threadId === undefined ? session.active : session.current.get(owner.threadId));
    const tab = requested ? session.tabs.get(requested) : undefined;
    if (id !== undefined && (!tab || !visible(tab, owner)))
        invalid("Unknown tab");
    return tab ?? [...session.tabs.values()].find(t => visible(t, owner));
}
function activate(session, tab) {
    const previous = session.active && session.tabs.get(session.active);
    if (previous && previous !== tab)
        previous.pending = undefined;
    session.active = tab.id;
    if (tab.thread !== undefined)
        session.current.set(tab.thread, tab.id);
}
function register(session, page, thread) {
    if (session.tabs.size >= 32 || session.abort.signal.aborted || page.isClosed()) {
        void page.close().catch(() => { });
        return;
    }
    const tab = { id: randomUUID(), thread, page, refs: new Map(), revision: 0 };
    session.tabs.set(tab.id, tab);
    activate(session, tab);
    page.on("close", () => {
        invalidate(tab);
        session.tabs.delete(tab.id);
        if (thread !== undefined && session.current.get(thread) === tab.id)
            session.current.delete(thread);
        if (session.active === tab.id)
            session.active = undefined;
    });
    page.on("framenavigated", frame => {
        if (frame !== page.mainFrame())
            return;
        invalidate(tab);
        if (frame.url() !== "about:blank" && !browserUrl(frame.url()))
            void page.close().catch(() => { });
    });
    page.on("popup", popup => {
        if (popup.url() !== "about:blank" && !browserUrl(popup.url()))
            void popup.close().catch(() => { });
        else
            register(session, popup, thread);
    });
    return tab;
}
/** Only the persistent headless context owns browser input. Never attach to a user's GUI browser. */
export class BrowserManager {
    options;
    sessions = new Map();
    queues = new Map();
    seq = 0;
    ref = 0;
    constructor(options) { this.options = options; }
    invalidateApprovals() {
        for (const session of this.sessions.values()) {
            for (const tab of session.tabs.values())
                tab.pending = undefined;
        }
    }
    async launch(owner, signal) {
        const key = ownerKey(owner);
        const files = await prepareFiles(this.options.rootDir, key);
        signal.throwIfAborted();
        const proxy = await startBrowserProxy();
        let context;
        try {
            const { width, height } = this.options;
            context = await chromium.launchPersistentContext(files.profile, {
                channel: "chrome", headless: true, chromiumSandbox: true, viewport: { width, height },
                proxy: proxy.proxy, acceptDownloads: false, serviceWorkers: "block", timeout: 20_000,
                args: ["--proxy-bypass-list=<-loopback>", "--disable-quic", "--disable-sync", "--disable-extensions",
                    "--disable-background-networking", "--disable-default-apps", "--no-first-run", "--mute-audio",
                    "--force-webrtc-ip-handling-policy=disable_non_proxied_udp", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
            });
            context.setDefaultTimeout(5_000);
            context.setDefaultNavigationTimeout(18_000);
            await context.route("**/*", route => browserUrl(route.request().url()) ? route.fallback() : route.abort("blockedbyclient"));
            // Keep one unowned blank anchor so closing the last user tab cannot quit Chrome.
            // Never assign a restored tab to a thread. Disable website access to the host clipboard.
            const restored = context.pages();
            const anchor = await context.newPage();
            const cdp = await context.newCDPSession(anchor);
            for (const name of ["clipboard-read", "clipboard-write"]) {
                await cdp.send("Browser.setPermission", { permission: { name }, setting: "denied" });
            }
            await cdp.detach();
            await Promise.all(restored.map(page => page.close()));
            signal.throwIfAborted();
            const session = { owner, context, proxy, files, abort: new AbortController(), tabs: new Map(), current: new Map() };
            context.once("close", () => this.remove(session));
            this.sessions.set(key, session);
            return session;
        }
        catch (error) {
            proxy.close();
            await context?.close().catch(() => { });
            throw error;
        }
    }
    remove(session) {
        if (session.abort.signal.aborted)
            return;
        clearTimeout(session.timer);
        session.abort.abort();
        session.proxy.close();
        const key = ownerKey(session.owner);
        if (this.sessions.get(key) === session)
            this.sessions.delete(key);
    }
    async dispose(session) {
        this.remove(session);
        await session.context.close();
    }
    touch(session) {
        clearTimeout(session.timer);
        if (session.abort.signal.aborted)
            return;
        session.timer = setTimeout(() => {
            if (!this.queues.has(ownerKey(session.owner)))
                void this.dispose(session).catch(() => { });
        }, session.files.idleMinutes * 60_000);
        session.timer.unref();
    }
    async scheduled(owner, fn, signal) {
        if (!owner.accountId || !owner.botId || owner.threadId === "")
            invalid("Missing browser owner");
        const key = ownerKey(owner);
        const previous = this.queues.get(key);
        const abort = previous?.abort ?? new AbortController();
        const combined = signal ? AbortSignal.any([signal, abort.signal]) : abort.signal;
        const work = (async () => {
            await previous?.done;
            combined.throwIfAborted();
            const session = this.sessions.get(key) ?? await this.launch(owner, combined);
            clearTimeout(session.timer);
            // Cancellation applies to the in-flight operation only. Revocation explicitly
            // closes the session. A queued takeover waits for any dispatched input to settle.
            try {
                combined.throwIfAborted();
                const result = await fn(session, AbortSignal.any([combined, session.abort.signal]));
                combined.throwIfAborted();
                return result;
            }
            finally {
                this.touch(session);
            }
        })();
        const entry = { owner, abort, done: work.then(() => { }, () => { }) };
        this.queues.set(key, entry);
        try {
            return await work;
        }
        catch (error) {
            if (error instanceof ComputerError)
                throw error;
            throw new ComputerError("computer/unavailable", combined.aborted ? "Browser operation cancelled" : "Browser operation failed");
        }
        finally {
            if (this.queues.get(key) === entry)
                this.queues.delete(key);
        }
    }
    async close(owner) {
        const matches = (s) => !owner || (owner.accountId === s.owner.accountId && (!owner.botId || owner.botId === s.owner.botId));
        const work = [...this.queues.values()].filter(matches);
        const sessions = [...this.sessions.values()].filter(matches);
        const closing = sessions.map(session => this.dispose(session));
        for (const item of work)
            item.abort.abort();
        await Promise.all([...closing, ...work.map(item => item.done)]);
    }
    async status(session, owner) {
        const tabs = await Promise.all([...session.tabs.values()].filter(t => visible(t, owner)).map(async (tab) => ({
            id: tab.id, title: (await tab.page.title().catch(() => "")).slice(0, 512), url: tab.page.url().slice(0, 4096),
        })));
        const { autoDownload, idleMinutes, uploadsDir, downloadsDir } = session.files;
        return { tabs, activeTabId: selected(session, owner)?.id ?? null, autoDownload, idleMinutes,
            ...(owner.threadId === undefined ? { uploadsDir, downloadsDir, downloads: await session.files.list() } : {}) };
    }
    async newTab(session, owner) {
        if (session.tabs.size >= 32)
            invalid("Tab limit reached");
        return register(session, await session.context.newPage(), owner.threadId) ?? invalid("Cannot create tab");
    }
    async run(owner, input, signal) {
        return this.scheduled(owner, async (session, abort) => {
            const { action } = input;
            if (owner.threadId !== undefined && ["settings", "clear", "restart", "status"].includes(action))
                invalid("Human-only browser control");
            if (action === "restart" || action === "clear") {
                await this.dispose(session);
                signal?.throwIfAborted();
                if (action === "clear")
                    await session.files.clear();
                return { tabs: [], activeTabId: null, autoDownload: session.files.autoDownload, idleMinutes: session.files.idleMinutes,
                    downloads: await session.files.list() };
            }
            if (action === "settings")
                await session.files.configure(input.autoDownload ?? session.files.autoDownload, input.idleMinutes ?? session.files.idleMinutes);
            if (["settings", "status", "tabs"].includes(action))
                return this.status(session, owner);
            const url = input.url !== undefined ? browserUrl(input.url) ?? invalid("Only public HTTP(S) URLs allowed") : undefined;
            if ((action === "open" || action === "download") && !url)
                invalid("URL required");
            if (["switch_tab", "close_tab"].includes(action) && !input.tabId)
                invalid("Tab id required");
            const requested = action !== "new_tab" && selected(session, owner, input.tabId);
            if (input.approvalToken !== undefined && (!requested || !owner.threadId || requested.id !== session.active)) {
                invalid("Browser approval expired or target changed");
            }
            const tab = requested || await this.newTab(session, owner);
            const page = tab.page;
            safePage(page);
            activate(session, tab);
            if (action === "close_tab") {
                await page.close();
                return this.status(session, owner);
            }
            if (action === "switch_tab")
                return this.status(session, owner);
            const entry = input.ref ? tab.refs.get(input.ref) ?? invalid("Expired browser reference") : undefined;
            const handle = entry?.handle;
            const element = handle ? await describe(handle, !!entry?.digest) : undefined;
            if (entry?.digest && entry.digest !== controlDigest(element?.markup)) {
                tab.pending = undefined;
                invalid("Browser control changed since snapshot");
            }
            const upload = action === "upload" ? await session.files.upload(input.fileName ?? invalid("File name required")) : undefined;
            // Bind key/coordinate approvals to what the browser would actually act on.
            // Never send HTML or input values to the approval UI.
            const coords = action === "click" && !handle ? point(page, input.x, input.y) : undefined;
            const focusTarget = !handle && (coords || action === "type" || action === "press")
                ? await page.evaluate(xy => {
                    const el = xy ? document.elementFromPoint(...xy) : document.activeElement;
                    return el ? [el.tagName, el.id, el.getAttribute("name"), el.getAttribute("aria-label"),
                        el.getAttribute("href"), el.textContent?.slice(0, 160)] : null;
                }, coords) : undefined;
            const target = upload ? [element, createHash("sha256").update(upload.buffer).digest("hex")] : element ?? focusTarget;
            let reason = approvalReason(input, element, session.files.autoDownload);
            if (!reason && action === "click" && handle && !await plainLink(handle, page.url(), element?.href ?? "")) {
                reason = "Click may submit data or change website state";
            }
            const source = page.url();
            const revision = tab.revision;
            const issue = reason && tab.thread && handle && element?.markup
                ? await issueReview(source, input, handle, element.tag, element.markup) : undefined;
            const current = () => session.active === tab.id && tab.revision === revision && page.url() === source;
            if ((issue || input.approvalToken !== undefined) && !current())
                invalid("Browser page changed");
            const until = tab.pending?.until;
            abort.throwIfAborted();
            const review = authorize(tab, input, reason, target, issue);
            if (review) {
                const host = (action === "download" ? url : browserUrl(page.url()))?.hostname ?? "";
                const label = (element?.name || input.fileName || input.key || (action === "click" ? `(${input.x}, ${input.y})` : action))
                    .replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, " ").slice(0, 120);
                return { ...review, host, label };
            }
            abort.throwIfAborted();
            if (input.approvalToken !== undefined) {
                if (!issue || !until)
                    invalid("Browser approval expired or target changed");
                await navigateIssues(page, issue.href, () => current() && Date.now() < until, abort);
                const title = (await page.title()).slice(0, 512);
                if (page.url() !== issue.href || session.active !== tab.id)
                    invalid("Browser page changed");
                return { tabId: tab.id, url: issue.href, title };
            }
            switch (action) {
                case "open":
                case "new_tab":
                    if (url)
                        await page.goto(url.href, { waitUntil: "domcontentloaded", signal: abort });
                    break;
                case "back":
                    await page.goBack({ waitUntil: "domcontentloaded", signal: abort });
                    break;
                case "forward":
                    await page.goForward({ waitUntil: "domcontentloaded", signal: abort });
                    break;
                case "reload":
                    await page.reload({ waitUntil: "domcontentloaded", signal: abort });
                    break;
                case "snapshot": return { tabId: tab.id, url: page.url().slice(0, 4096), ...await snapshot(tab, () => `e${++this.ref}`, abort) };
                case "screenshot": {
                    const { jpeg, width, height } = await this.capture(page);
                    return { jpegBase64: jpeg.toString("base64"), width, height };
                }
                case "click":
                    if (handle)
                        await handle.click({ signal: abort });
                    else
                        await page.mouse.click(...point(page, input.x, input.y));
                    break;
                case "fill":
                    if (!handle || input.text === undefined)
                        invalid("ref and text required");
                    await handle.fill(input.text, { signal: abort });
                    break;
                case "type":
                    if (input.text === undefined)
                        invalid("text required");
                    await handle?.focus();
                    abort.throwIfAborted();
                    await page.keyboard.insertText(input.text);
                    break;
                case "select":
                    if (!handle || !input.text)
                        invalid("ref and text required");
                    await handle.selectOption(input.text, { signal: abort });
                    break;
                case "press":
                    if (!input.key || !pageKeys.has(input.key))
                        invalid("Unsupported page key");
                    await handle?.focus();
                    abort.throwIfAborted();
                    await page.keyboard.press(input.key);
                    break;
                case "scroll":
                    if (input.x !== undefined || input.y !== undefined)
                        await page.mouse.move(...point(page, input.x, input.y));
                    await page.mouse.wheel(input.deltaX ?? 0, input.deltaY ?? 0);
                    break;
                case "wait":
                    await delay(Math.min(input.waitMs ?? 500, 30_000), undefined, { signal: abort });
                    break;
                case "upload":
                    if (!handle || !upload || element?.type !== "file")
                        invalid("File input required");
                    await handle.setInputFiles(upload, { signal: abort });
                    break;
                case "download": {
                    if (!url)
                        invalid("Download URL required");
                    const name = input.fileName ?? decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
                    const cookies = browserUrl(page.url())?.origin === url.origin ? await session.context.cookies(url.href) : [];
                    return session.files.download(url.href, name, cookies.map(c => `${c.name}=${c.value}`).join("; "), abort);
                }
                default: invalid("Unknown browser action");
            }
            safePage(page);
            return owner.threadId === undefined ? this.status(session, owner) : { tabId: tab.id, url: page.url().slice(0, 4096), title: (await page.title()).slice(0, 512) };
        }, signal);
    }
    async capture(page) {
        safePage(page);
        const jpeg = await page.screenshot({ type: "jpeg", quality: 68, timeout: 4_000 });
        safePage(page);
        return { jpeg, seq: ++this.seq, width: this.options.width, height: this.options.height, timestampMs: Date.now() };
    }
    async frame(owner) {
        const session = this.sessions.get(ownerKey(owner));
        const tab = session && selected(session, owner);
        if (!session || !tab)
            return this.scheduled(owner, async (current) => this.capture((selected(current, owner) ?? await this.newTab(current, owner)).page));
        this.touch(session);
        const frame = await this.capture(tab.page);
        if (session.abort.signal.aborted || selected(session, owner) !== tab)
            invalid("Browser frame changed");
        return frame;
    }
    input(owner, send, signal) {
        const session = this.sessions.get(ownerKey(owner));
        const tab = session && selected(session, owner);
        if (!session || !tab)
            invalid("No active browser page");
        return this.scheduled(owner, async (current) => {
            signal?.throwIfAborted();
            if (current !== session || selected(session, owner) !== tab)
                invalid("Browser page changed");
            invalidate(tab);
            safePage(tab.page);
            await send(tab.page);
        });
    }
    async mouse(owner, params, signal) { await this.input(owner, page => sendMouse(page, params), signal); }
    async keyboard(owner, params, signal) { await this.input(owner, page => sendKeyboard(page, params), signal); }
}
