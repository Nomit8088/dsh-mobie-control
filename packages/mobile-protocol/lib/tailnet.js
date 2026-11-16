/** Business endpoints belong to the private tailnet; network membership grants no business authority. */
export function isTailnetHost(value) {
    let host = value.toLowerCase();
    if (host.startsWith("[") && host.endsWith("]") && host.includes(":"))
        host = host.slice(1, -1);
    if (host.includes("[") || host.includes("]"))
        return false;
    const parts = host.split(".");
    if (parts.length === 4 && parts.every((part) => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255)) {
        return Number(parts[0]) === 100 && Number(parts[1]) >= 64 && Number(parts[1]) <= 127;
    }
    // URL parsing canonicalizes and validates IPv6 without involving DNS.
    if (host.includes(":")) {
        try {
            const canonical = new URL("http://[" + host + "]/").hostname.slice(1, -1);
            return canonical.startsWith("fd7a:115c:a1e0:");
        }
        catch {
            return false;
        }
    }
    return host.endsWith(".ts.net") && host.length <= 253 && host.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
}
export function assertTailnetEndpoint(value) {
    const endpoint = new URL(value);
    if (endpoint.protocol !== "wss:" || !isTailnetHost(endpoint.hostname) || endpoint.pathname !== "/mobile/v2" ||
        endpoint.username !== "" || endpoint.password !== "" || endpoint.search !== "" || endpoint.hash !== "") {
        throw new TypeError("business endpoint must be a tailnet wss:// host at /mobile/v2");
    }
    return endpoint;
}
