/** JSON reply; `cache-control: no-store` keeps a token-bearing body out of caches. */
export function reply(response, status, value) {
    response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    response.end(JSON.stringify(value));
}
export function replyHtml(response, status, html) {
    response.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    response.end(html);
}
export function readBody(request) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        request.on("data", (chunk) => chunks.push(chunk));
        request.on("end", () => {
            if (chunks.length === 0)
                return resolve({});
            try {
                resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
            }
            catch (error) {
                reject(error);
            }
        });
        request.on("error", reject);
    });
}
/**
 * HTML is served when the caller asks for it explicitly (`?format=html`, which
 * is what the page-to-page links use) or when a browser navigates
 * (`Accept: text/html`). `?format=json` always wins, so every existing JSON
 * caller keeps its exact behaviour.
 */
export function wantsHtml(request, url) {
    const format = url.searchParams.get("format");
    if (format === "json")
        return false;
    if (format === "html")
        return true;
    return request.headers.accept?.includes("text/html") === true;
}
/** Normalize `bindings()` (bridge.ts adminBindings) into the page's row shape. */
export function projectBindings(listing, adminToken) {
    const rawItems = Array.isArray(listing.items) ? listing.items : [];
    const items = [];
    for (const raw of rawItems) {
        if (typeof raw !== "object" || raw === null)
            continue;
        const item = raw;
        const revokedAt = typeof item.revokedAt === "number" ? item.revokedAt : null;
        items.push({
            bindingId: String(item.bindingId ?? ""),
            deviceId: String(item.deviceId ?? ""),
            deviceName: typeof item.deviceName === "string" ? item.deviceName : null,
            platform: typeof item.platform === "string" ? item.platform : null,
            role: String(item.role ?? "operator"),
            authEpoch: Number(item.authEpoch ?? 0),
            createdAt: Number(item.createdAt ?? 0),
            certificateExpiresAt: Number(item.certificateExpiresAt ?? 0),
            revokedAt,
        });
    }
    const data = { hostId: String(listing.hostId ?? ""), items };
    if (adminToken !== undefined)
        data.adminToken = adminToken;
    return data;
}
/**
 * Optional server-side confirmation for destructive calls (defense in depth for
 * the page's modal). Absent `confirm` keeps the historical behaviour so the
 * bridge-probe / mobile-e2e admin clients keep working; when present it must
 * match the target's deviceId or deviceName, which stops a script that has the
 * token from revoking the wrong row by accident.
 */
export function assertRevokeConfirmation(listing, body) {
    if (typeof body !== "object" || body === null || Array.isArray(body))
        return;
    const record = body;
    const confirm = record.confirm;
    if (confirm === undefined)
        return;
    if (typeof confirm !== "string" || confirm.length === 0) {
        throw new Error("confirm must be a non-empty string");
    }
    const wantedBinding = typeof record.bindingId === "string" ? record.bindingId : undefined;
    const wantedDevice = typeof record.deviceId === "string" ? record.deviceId : undefined;
    if (wantedBinding === undefined && wantedDevice === undefined)
        return;
    const rawItems = Array.isArray(listing.items) ? listing.items : [];
    const matches = rawItems.some((raw) => {
        if (typeof raw !== "object" || raw === null)
            return false;
        const item = raw;
        if (wantedBinding !== undefined && item.bindingId !== wantedBinding)
            return false;
        if (wantedDevice !== undefined && item.deviceId !== wantedDevice)
            return false;
        const deviceId = typeof item.deviceId === "string" ? item.deviceId : "";
        const deviceName = typeof item.deviceName === "string" ? item.deviceName : "";
        return confirm === deviceId || confirm === deviceName || (deviceName.length > 0 && confirm === deviceName);
    });
    if (!matches)
        throw new Error("confirm does not match the target deviceId/deviceName");
}
