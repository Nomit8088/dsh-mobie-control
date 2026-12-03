import { BotError } from "@dsh-mobile/protocol";
import { validateBrowserNavigationUrl } from "./egress-proxy.js";
import { publicWebMimeType, readPublicWebBody, requestPublicWeb, withPublicWebDeadline, } from "./public-web-http.js";
export const PUBLIC_URL_MAX_LENGTH = 2048;
const MAX_BODY_BYTES = 256 * 1024;
const MAX_REDIRECTS = 3;
const HTTP_PORTS = new Set([80]);
const HTTPS_PORTS = new Set([443]);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const HTML_TYPES = new Set(["text/html", "application/xhtml+xml"]);
const TEXT_TYPES = new Set(["text/plain", "text/markdown"]);
const CREDENTIAL_PARAMS = new Set([
    "accesstoken", "refreshtoken", "idtoken", "token", "authtoken", "authorization", "apikey", "password",
    "clientsecret", "signature", "sig", "xamzsignature", "xamzcredential", "xamzsecuritytoken", "xgoogsignature", "xgoogcredential",
]);
function validatePublicSourceUrl(raw, options, excludedHosts, base) {
    if (!raw || raw.length > PUBLIC_URL_MAX_LENGTH || /[\u0000-\u0020\u007f\\]/u.test(raw) ||
        (!base && !/^https?:\/\//iu.test(raw))) {
        throw new BotError("protocol/args-invalid", "Provide a valid public HTTP or HTTPS URL");
    }
    let url;
    try {
        url = new URL(raw, base);
    }
    catch {
        throw new BotError("protocol/args-invalid", "Provide a valid public HTTP or HTTPS URL");
    }
    url.hash = "";
    if (url.href.length > PUBLIC_URL_MAX_LENGTH) {
        throw new BotError("protocol/args-invalid", "The public URL is too long");
    }
    if (/^(?:https?:)?\/\/[^/?#]*@/iu.test(raw) ||
        [...url.searchParams.keys()].some(key => CREDENTIAL_PARAMS.has(key.toLowerCase().replace(/[-_]/gu, "")))) {
        throw new BotError("capability/forbidden", "URLs containing credentials are blocked");
    }
    if (excludedHosts.has(url.hostname) || (base?.protocol === "https:" && url.protocol === "http:")) {
        throw new BotError("capability/forbidden", "The destination is blocked by public web policy");
    }
    const target = validateBrowserNavigationUrl(url.href, {
        allowedDomains: options.allowedDomains,
        blockedDomains: options.blockedDomains,
        allowedPorts: url.protocol === "https:" ? HTTPS_PORTS : HTTP_PORTS,
    });
    if (!target.ok)
        throw new BotError("capability/forbidden", "The destination is blocked by public web policy");
    return target;
}
const NAMED_ENTITIES = new Map([
    ["amp", "&"], ["lt", "<"], ["gt", ">"], ["quot", '"'], ["apos", "'"], ["nbsp", " "],
    ["ndash", "–"], ["mdash", "—"], ["lsquo", "‘"], ["rsquo", "’"], ["ldquo", "“"], ["rdquo", "”"], ["hellip", "…"],
]);
function cleanText(text) {
    return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/gu, "").replace(/\s+/gu, " ").trim();
}
export function normalizePublicSearchResultUrl(raw) {
    try {
        return validatePublicSourceUrl(raw, {}, new Set()).url.href;
    }
    catch {
        return undefined;
    }
}
export function decodePublicWebEntities(text) {
    return text.replace(/&(?:#(x[0-9a-f]{1,6}|[0-9]{1,7})|([a-z][a-z0-9]{1,31}));/giu, (entity, numeric, named) => {
        if (named)
            return NAMED_ENTITIES.get(named.toLowerCase()) ?? entity;
        if (!numeric)
            return entity;
        const hex = numeric[0]?.toLowerCase() === "x";
        const point = Number.parseInt(hex ? numeric.slice(1) : numeric, hex ? 16 : 10);
        return point === 0 || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff) ? "�" : String.fromCodePoint(point);
    });
}
const HIDDEN_HTML_TAGS = new Set(["head", "script", "style", "template", "noscript", "iframe", "svg", "object", "canvas"]);
const RAW_HTML_TAGS = new Set(["script", "style", "iframe"]);
const BLOCK_HTML_TAGS = new Set([
    "article", "aside", "blockquote", "br", "div", "footer", "h1", "h2", "h3", "h4", "h5", "h6", "header",
    "hr", "li", "main", "nav", "p", "pre", "section", "table", "td", "th", "tr",
]);
function extractHtmlText(html) {
    const text = [];
    const title = [];
    const hidden = [];
    let inTitle = false;
    let titleFound = false;
    let offset = 0;
    const saveText = (end) => {
        if (inTitle)
            title.push(html.slice(offset, end));
        else if (!hidden.length)
            text.push(html.slice(offset, end));
    };
    // Tokenize static markup only. The body is already bounded and no subresources are requested.
    for (const match of html.matchAll(/<!--[\s\S]*?(?:-->|$)|<![^<>]*>|<(\/?)([a-z][\w:-]*)(?:"[^"]*"|'[^']*'|[^"'<>])*>/giu)) {
        saveText(match.index);
        offset = match.index + match[0].length;
        const tag = match[2]?.toLowerCase();
        if (!tag)
            continue;
        const closing = match[1] === "/";
        const top = hidden.at(-1);
        if (inTitle) {
            if (closing && tag === "title") {
                inTitle = false;
                titleFound = true;
            }
            continue;
        }
        if (closing && tag === top) {
            hidden.pop();
            continue;
        }
        if (top && RAW_HTML_TAGS.has(top))
            continue;
        if (!closing && tag === "title" && !titleFound && (!top || top === "head")) {
            inTitle = true;
        }
        else if (!closing && HIDDEN_HTML_TAGS.has(tag)) {
            // XHTML and foreign SVG markup can contain explicitly self-closing elements.
            if (!match[0].endsWith("/>") || RAW_HTML_TAGS.has(tag))
                hidden.push(tag);
        }
        else if (!top && BLOCK_HTML_TAGS.has(tag)) {
            text.push(" ");
        }
    }
    saveText(html.length);
    return { title: cleanText(decodePublicWebEntities(title.join(""))), text: cleanText(decodePublicWebEntities(text.join(""))) };
}
function decodeBody(body, contentType, truncated) {
    const charset = /;\s*charset\s*=\s*"?([\w-]+)/iu.exec(contentType ?? "")?.[1] ?? "utf-8";
    let decoder;
    try {
        decoder = new TextDecoder(charset);
    }
    catch {
        decoder = new TextDecoder();
    }
    return decoder.decode(body, { stream: truncated });
}
export function createPublicUrlReader(options = {}) {
    const excludedHosts = new Set(options.excludedOrigins?.map(origin => new URL(origin).hostname));
    return async (input) => withPublicWebDeadline(input.signal, async (signal) => {
        try {
            let target = validatePublicSourceUrl(input.url, options, excludedHosts);
            for (let redirects = 0;; redirects++) {
                const response = await requestPublicWeb(target.url, target.port, {
                    accept: "text/html, application/xhtml+xml, text/plain, text/markdown",
                }, signal, options);
                try {
                    if (response.statusCode && REDIRECT_STATUSES.has(response.statusCode)) {
                        if (redirects >= MAX_REDIRECTS)
                            throw new BotError("search/failed", "The public URL redirected too many times");
                        if (!response.headers.location)
                            throw new BotError("search/failed", "The public URL returned an invalid redirect");
                        target = validatePublicSourceUrl(response.headers.location, options, excludedHosts, target.url);
                        continue;
                    }
                    if (response.statusCode !== 200)
                        throw new BotError("search/failed", "The public page could not be retrieved");
                    const mime = publicWebMimeType(response);
                    const html = mime !== undefined && HTML_TYPES.has(mime);
                    if ((!html && (mime === undefined || !TEXT_TYPES.has(mime))) ||
                        /^\s*attachment\b/iu.test(response.headers["content-disposition"] ?? "")) {
                        throw new BotError("search/failed", "This reader supports public HTML and plain or Markdown text pages");
                    }
                    const { body, truncated } = await readPublicWebBody(response, MAX_BODY_BYTES);
                    const decoded = decodeBody(body, response.headers["content-type"], truncated);
                    const page = html ? extractHtmlText(decoded) : { title: "", text: cleanText(decoded) };
                    if (!page.text)
                        throw new BotError("search/failed", "The public page did not contain readable text");
                    return { title: page.title.slice(0, 300) || target.url.hostname, url: target.url.href, text: page.text, truncated };
                }
                finally {
                    response.destroy();
                }
            }
        }
        catch (error) {
            if (error instanceof BotError)
                throw error;
            throw new BotError("search/failed", "The public page could not be retrieved");
        }
    });
}
