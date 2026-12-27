import { createHash } from "node:crypto";
const API = "https://api.notion.com/v1";
const VERSION = "2026-03-11";
const TEXT = new Set(["paragraph", "heading_1", "heading_2", "heading_3", "bulleted_list_item", "numbered_list_item",
    "to_do", "toggle", "quote", "callout", "code"]);
function failure(status) {
    return Object.assign(new Error("Notion request failed"), { status });
}
function check(ok, status = 502) {
    if (!ok)
        throw failure(status);
}
function object(value) {
    check(value && typeof value === "object" && !Array.isArray(value));
    return value;
}
function uuid(value) {
    check(typeof value === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value), 403);
    return value;
}
function cursor(value) {
    check(typeof value === "string" && /^[\w.:@+/=-]{1,512}$/.test(value));
    return value;
}
function batch(data, previous) {
    check(data.object === "list" && Array.isArray(data.results) && data.results.length <= 100);
    const nextCursor = data.has_more === true ? cursor(data.next_cursor) : null;
    check((data.has_more === true || (data.has_more === false && data.next_cursor === null)) && nextCursor !== previous);
    return { items: data.results.map(object), nextCursor };
}
async function boundedJson(response, limit) {
    const reader = response.body?.getReader();
    check(reader);
    try {
        const chunks = [];
        for (;;) {
            const { done, value } = await reader.read();
            if (done)
                break;
            limit -= value.byteLength;
            check(limit >= 0);
            chunks.push(value);
        }
        return object(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))));
    }
    catch {
        void reader.cancel().catch(() => { });
        // A JSON parser's error message may include credentials or page content.
        throw failure(502);
    }
    finally {
        reader.releaseLock();
    }
}
function plain(parts) {
    check(Array.isArray(parts) && parts.length <= 100);
    let value = "";
    for (const part of parts.map(object)) {
        // Only the author's literal text. Never resolve mentions or expose href/preview fields.
        if (part.type !== "text")
            return undefined;
        const text = object(part.text);
        check(typeof text.content === "string");
        value += text.content;
    }
    return value;
}
function richText(value) {
    check(!/\p{Cs}/u.test(value), 400);
    const parts = [];
    for (let start = 0; start < value.length;) {
        let end = Math.min(value.length, start + 2000);
        if (/[\uD800-\uDBFF]/.test(value[end - 1]))
            end--;
        parts.push({ type: "text", text: { content: value.slice(start, end) } });
        start = end;
    }
    return parts;
}
function inspect(data, kind) {
    check(data.object === kind && data.in_trash === false && data.archived !== true && !data.custom_page, 403);
    const parent = object(data.parent);
    const parentKind = parent.type === "page_id" ? "page" : parent.type === "block_id" ? "block" : undefined;
    check(parentKind || (kind === "page" && parent.type === "workspace" && parent.workspace === true), 403);
    const parentId = parentKind ? uuid(parent[`${parentKind}_id`]) : null;
    const id = uuid(data.id);
    check(typeof data.last_edited_time === "string" && Number.isFinite(Date.parse(data.last_edited_time)));
    const common = { id, parentId, parentKind, readable: true, truncated: false };
    if (kind === "page") {
        const title = object(object(data.properties).title);
        check(title.type === "title" && title.has_more !== true);
        const value = plain(title.title);
        check(value !== undefined, 403);
        const version = createHash("sha256").update(JSON.stringify([id, parentKind, parentId, data.last_edited_time, value])).digest("hex");
        return { ...common, kind, value, version, writable: "on-create" };
    }
    check(typeof data.type === "string" && typeof data.has_children === "boolean");
    const block = { ...common, version: data.last_edited_time, writable: false, hasChildren: data.has_children };
    if (data.type === "child_page") {
        const value = object(data.child_page).title;
        check(typeof value === "string");
        return { ...block, kind: "page", value };
    }
    if (TEXT.has(data.type)) {
        const value = plain(object(data[data.type]).rich_text);
        if (value !== undefined)
            return { ...block, kind: "text", value };
    }
    // Unsupported content is never followed. Reading a page containing it fails closed.
    return { ...block, kind: data.type === "synced_block" ? "synced" : data.type === "child_database" ? "database" : "link", value: "" };
}
function credential(value) {
    check(typeof value === "string" && value.length <= 1700 && /^[a-zA-Z0-9._~+/-]+=*$/.test(value), 401);
    return value;
}
export function createNotionUpstream(config, clientSecret, publicOrigin, fetcher = fetch) {
    const { clientId, redirectUri } = config;
    const origin = URL.parse(publicOrigin);
    if (config.authorizeUrl !== `${API}/oauth/authorize` || config.pkce || origin?.protocol !== "https:" ||
        redirectUri !== `${origin.origin}/oauth/notion/callback` || !/^[\w.-]{1,256}$/.test(clientId) || !/^[!-~]{1,4096}$/.test(clientSecret)) {
        throw new Error("Invalid Notion API configuration. Check the OAuth client, public HTTPS callback, authorization URL and PKCE setting.");
    }
    const basic = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`;
    const refreshing = new Map();
    async function request(path, authorization, body) {
        const response = await fetcher(API + path, {
            method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(10_000),
            headers: { Authorization: authorization, "Notion-Version": VERSION, Accept: "application/json", "Content-Type": "application/json" },
            ...(body ? { body: JSON.stringify(body) } : {}),
        }).catch(() => { throw failure(502); });
        if (!response.ok) {
            void response.body?.cancel().catch(() => { });
            throw failure(response.status);
        }
        return boundedJson(response, path === "/oauth/token" ? 32 * 1024 : 2 * 1024 * 1024);
    }
    // The whole grant is one opaque value in the existing encrypted connection record.
    function grant(data) {
        check(data.token_type === "bearer" && data.clientId === clientId, 401);
        const { expiresAt } = data;
        check(typeof expiresAt === "number" && Number.isSafeInteger(expiresAt) && expiresAt > 0);
        return { clientId, token_type: "bearer", access_token: credential(data.access_token),
            refresh_token: data.refresh_token == null ? null : credential(data.refresh_token),
            bot_id: uuid(data.bot_id), workspace_id: uuid(data.workspace_id), expiresAt };
    }
    function unpack(token) {
        try {
            return grant(object(JSON.parse(token)));
        }
        catch {
            throw failure(401);
        }
    }
    async function exchange(body) {
        const data = await request("/oauth/token", basic, body);
        const seconds = data.expires_in;
        check(seconds === undefined || (typeof seconds === "number" && Number.isSafeInteger(seconds) && seconds > 0));
        return grant({ ...data, clientId, expiresAt: seconds ? Date.now() + seconds * 1000 : Number.MAX_SAFE_INTEGER });
    }
    function bearer(token) {
        const data = unpack(token);
        check(data.expiresAt > Date.now(), 401);
        return `Bearer ${data.access_token}`;
    }
    return {
        createMode: "root-child",
        async exchange(code, verifier) {
            check(!verifier && typeof code === "string" && /^[!-~]{1,1024}$/.test(code), 400);
            const data = await exchange({ grant_type: "authorization_code", code, redirect_uri: redirectUri });
            return { token: JSON.stringify(data), expiresAt: data.refresh_token ? Number.MAX_SAFE_INTEGER : data.expiresAt };
        },
        async refresh(token) {
            const previous = unpack(token);
            check(previous.refresh_token, 401);
            const pending = refreshing.get(token);
            if (pending)
                return pending;
            const next = exchange({ grant_type: "refresh_token", refresh_token: previous.refresh_token }).then(data => {
                check(previous.bot_id === data.bot_id && previous.workspace_id === data.workspace_id, 401);
                return JSON.stringify(data);
            }).catch(error => {
                if (error?.status === 400)
                    throw failure(401);
                throw error;
            }).finally(() => refreshing.delete(token));
            refreshing.set(token, next);
            return next;
        },
        async revision(token) {
            const me = await request("/users/me", bearer(token));
            const grant = unpack(token);
            check(me.object === "user" && me.type === "bot" && me.id === grant.bot_id, 401);
            const bot = object(me.bot);
            check(bot.workspace_id === undefined || bot.workspace_id === grant.workspace_id, 401);
            return grant.bot_id;
        },
        async inspect(token, id, kind = "page") {
            const item = inspect(await request(`/${kind === "block" ? "blocks" : "pages"}/${uuid(id)}`, bearer(token)), kind);
            check(item.id === id, 403);
            return item;
        },
        async candidates(token, start) {
            const data = await request("/search", bearer(token), { filter: { property: "object", value: "page" },
                page_size: 20, ...(start === undefined ? {} : { start_cursor: cursor(start) }) });
            const { items, nextCursor } = batch(data, start);
            const ids = items.filter(item => item.object === "page" && item.in_trash === false && !item.custom_page &&
                ["workspace", "page_id", "block_id"].includes(String(object(item.parent).type))).map(item => uuid(item.id));
            return { ids, nextCursor };
        },
        async children(token, parentId, start) {
            const params = new URLSearchParams({ page_size: "100" });
            if (start !== undefined)
                params.set("start_cursor", cursor(start));
            const data = await request(`/blocks/${uuid(parentId)}/children?${params}`, bearer(token));
            const list = batch(data, start);
            const items = list.items.map(data => inspect(data, "block"));
            check(items.every(item => item.parentId === parentId), 403);
            return { ids: items.map(item => item.id), items, nextCursor: list.nextCursor, truncated: false };
        },
        async create(token, draft, revision) {
            check(unpack(token).bot_id === revision && draft.title.trim() && draft.title.length <= 512 && draft.text.length <= 65_536, 409);
            const data = await request("/pages", bearer(token), {
                parent: { type: "page_id", page_id: uuid(draft.parentId) },
                properties: { title: { title: richText(draft.title) } },
                children: [{ object: "block", type: "paragraph", paragraph: { rich_text: richText(draft.text) } }],
            });
            const item = inspect(data, "page");
            check(item.parentKind === "page" && item.parentId === draft.parentId && item.value === draft.title && item.id !== draft.parentId, 409);
            return { id: item.id };
        },
    };
}
