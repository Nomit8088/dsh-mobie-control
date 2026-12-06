import { BOT_TURN_SOURCE_LABEL_LIMIT, BOT_TURN_SOURCE_LIMIT, isBotTurnSources, platformExact, } from "@dsh-mobile/protocol";
import { normalizePublicSearchResultUrl } from "../capabilities/public-url.js";
// Bound scanning independently of the source output cap.
const MAX_TOOL_ITEMS = 10;
const WEB_TRACKING_PARAMS = new Set([
    "utm_source", "utm_medium", "utm_campaign", "utm_id", "utm_term", "utm_content",
    "gclid", "dclid", "fbclid", "msclkid",
]);
function hasOrdinaryFragment(value) {
    const start = value.indexOf("#");
    if (start === -1)
        return true;
    try {
        return /^[\p{L}\p{N}_.:-]*$/u.test(decodeURIComponent(value.slice(start + 1)));
    }
    catch {
        return false;
    }
}
function field(value, key) {
    return value !== null && typeof value === "object" ? Object.getOwnPropertyDescriptor(value, key)?.value : undefined;
}
function labelOf(value) {
    if (typeof value !== "string")
        return "";
    return value.slice(0, BOT_TURN_SOURCE_LABEL_LIMIT * 2)
        .replace(/[\s\p{Cc}\p{Cf}\p{Cs}]+/gu, " ").trim()
        .slice(0, BOT_TURN_SOURCE_LABEL_LIMIT).replace(/\p{Cs}$/u, "").trimEnd();
}
export function createBotTurnSourceCollector(attachmentNames = []) {
    const sources = [];
    const connectorHints = new Set();
    const seen = new Set();
    function addSource(kind, title, url, showLink = true) {
        if (sources.length >= BOT_TURN_SOURCE_LIMIT)
            return;
        const label = labelOf(title);
        const key = (showLink ? url : undefined) ?? `${kind}\n${label}`;
        if (seen.has(key) || !isBotTurnSources([url === undefined ? { kind, label } : { kind, label, url }]))
            return;
        seen.add(key);
        sources.push(showLink && url !== undefined ? { kind, label, url } : { kind, label });
    }
    function addWebSource(title, rawUrl) {
        const normalized = normalizePublicSearchResultUrl(rawUrl);
        if (!normalized)
            return;
        const url = new URL(normalized);
        const showLink = [...url.searchParams.keys()].every(name => WEB_TRACKING_PARAMS.has(name.toLowerCase()))
            && hasOrdinaryFragment(rawUrl);
        url.search = "";
        // Query selectors and fragment routes can identify different content or contain private text.
        addSource("web", title, url.href, showLink);
    }
    function addItems(kind, items) {
        if (!Array.isArray(items))
            return;
        for (let index = 0; index < Math.min(items.length, MAX_TOOL_ITEMS) && sources.length < BOT_TURN_SOURCE_LIMIT; index++) {
            const item = field(items, index);
            const title = field(item, "title");
            const url = field(item, "url");
            if (kind === "web") {
                if (typeof url === "string")
                    addWebSource(title, url);
            }
            else if (typeof url === "string" || ((kind === "google" || kind === "mail") && url === undefined)) {
                addSource(kind, title, url);
            }
        }
    }
    function addConnectorResult(kind, result) {
        if (platformExact(result, {
            status: value => value === "unavailable",
            items: value => Array.isArray(value) && value.length === 0,
            truncated: value => value === false,
        })) {
            connectorHints.add(kind);
        }
        else if (field(result, "status") === "ok" && typeof field(result, "truncated") === "boolean") {
            addItems(kind, field(result, "items"));
        }
    }
    function addCliResult(kind, result) {
        const status = field(result, "status");
        if (status === "unavailable") {
            connectorHints.add(kind);
            return;
        }
        if (status !== "ok")
            return;
        const urls = field(result, "urls");
        if (!Array.isArray(urls))
            return;
        for (const rawUrl of urls.slice(0, MAX_TOOL_ITEMS)) {
            if (typeof rawUrl === "string")
                addSource(kind, rawUrl, rawUrl);
        }
    }
    for (let index = 0; index < Math.min(attachmentNames.length, BOT_TURN_SOURCE_LIMIT); index++) {
        addSource("attachment", attachmentNames[index]);
    }
    return {
        addToolResult(toolName, result) {
            if (field(result, "error") === true)
                return;
            switch (toolName) {
                case "bot_web_search":
                    if (typeof field(result, "truncated") === "boolean" && typeof field(result, "bytes") === "number") {
                        addItems("web", field(result, "results"));
                    }
                    break;
                case "bot_read_public_url": {
                    const url = field(result, "url");
                    if (typeof url === "string" && typeof field(result, "truncated") === "boolean" && typeof field(result, "text") === "string") {
                        addWebSource(field(result, "title"), url);
                    }
                    break;
                }
                case "bot_browser_open": {
                    const url = field(result, "url");
                    const status = field(result, "status");
                    if (typeof url === "string" && typeof status === "number" && Number.isInteger(status) && status >= 200 && status < 300
                        && typeof field(result, "truncated") === "boolean" && typeof field(result, "textSummary") === "string") {
                        addWebSource(field(result, "title"), url);
                    }
                    break;
                }
                case "bot_github_cli":
                    addCliResult("github", result);
                    break;
                case "bot_feishu_cli":
                    addCliResult("feishu", result);
                    break;
                case "bot_wecom_cli":
                    addCliResult("wecom", result);
                    break;
                case "bot_google_workspace":
                    addConnectorResult("google", result);
                    break;
                case "bot_mail":
                    addConnectorResult("mail", result);
                    break;
            }
        },
        snapshot() {
            return { sources: sources.map(source => ({ ...source })), connectorHints: [...connectorHints] };
        },
    };
}
