import { createHash } from "node:crypto";
import { isMacBrowserReviewTarget } from "@dsh-mobile/protocol";
import { invalid } from "./browser-files.js";
const fields = ["page", "state", "sort", "scope"];
const kind = (field) => field === "page" ? "paginate" : field === "scope" ? "query" : "filter";
export const sensitive = /delete|remove|submit|send|publish|purchase|order|pay|confirm|authorize|approve|accept|unsubscribe|logout|sign.?out|save|transfer|share|upload|comment|permission|invite|password|secret|token|credential|cookie|api[_ -]?key|glpat-|gh[pousr]_|\bsk-|删除|移除|提交|发送|发布|购买|下单|支付|付款|确认|授权|同意|退出|保存|转账|分享|上传|评论|权限|密码|密钥|令牌|验证码/i;
// Reject ambiguous paths, duplicate keys and parameters interpreted by other endpoints.
function listing(raw) {
    if (raw.length > 512 || !/^https:\/\/gitlab\.com\/[a-zA-Z0-9_.\/-]+\/-\/issues(?:\?[a-z0-9_=&]+)?$/.test(raw))
        return;
    const url = new URL(raw);
    const project = url.pathname.slice(1, -"/-/issues".length);
    const segments = project.split("/");
    if (url.href !== raw || project.length > 256 || sensitive.test(project) || segments.length < 2
        || segments.some(segment => !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,62}$/.test(segment)))
        return;
    if (url.search && url.search !== `?${url.searchParams}`)
        return;
    for (const [key, value] of url.searchParams) {
        const field = fields.find(f => f === key);
        if (!field || url.searchParams.getAll(key).length !== 1
            || !isMacBrowserReviewTarget({ action: "click", field, value, kind: kind(field) }))
            return;
    }
    return { url, project };
}
export const isIssueList = (raw) => !!listing(raw);
// Read authoritative attributes in Playwright's isolated world. Never execute a page handler.
async function matches(handle, predicate) {
    const found = await handle.$(`xpath=self::*[${predicate}]`);
    if (!found)
        return false;
    await found.dispose();
    return true;
}
// A page must not disguise a button as a plain link by overriding DOM getters.
export async function plainLink(handle, source, expected) {
    const href = await handle.getAttribute("href");
    if (!href || !URL.canParse(href, source) || new URL(href, source).href !== expected)
        return false;
    return matches(handle, `self::a[@href and not(@role or @download or ancestor::form or @data-method
    or @data-turbo-method or @data-action or @data-remote or @ping or @*[starts-with(name(),'on')])]`);
}
export async function issueReview(raw, input, handle, tag, markup) {
    const source = listing(raw);
    const { action, ref } = input;
    if (!source || sensitive.test(markup) || !ref || (action !== "click" && action !== "select"))
        return;
    const allowed = ["action", "ref", "tabId", "approved", "approvalToken", ...(action === "select" ? ["text"] : [])];
    if (Object.keys(input).some(key => !allowed.includes(key)) || !await handle.isVisible() || !await handle.isEnabled())
        return;
    if (!await matches(handle, `not(ancestor-or-self::form or @form or @formaction or @formmethod or @download or @target or @ping
    or @data-method or @data-turbo-method or @data-action or @data-remote or @multiple or @aria-disabled='true'
    or ancestor-or-self::*/@*[starts-with(name(),'on')] or descendant::*/@*[starts-with(name(),'on')]
    or ancestor::*[@contenteditable] or ancestor::a or ancestor::button or //base)`))
        return;
    const { url, project } = source;
    let target;
    if (action === "click") {
        const link = tag === "a" && await matches(handle, "self::a[@role='button' and @href]");
        if (!link && !(tag === "button" && await matches(handle, "self::button[@type='button' and @data-href]")))
            return;
        const href = await handle.getAttribute(link ? "href" : "data-href");
        if (!href || href.length > 512)
            return;
        const absolute = href.startsWith("?") ? url.origin + url.pathname + href : href.startsWith("/") ? url.origin + href : href;
        const next = listing(absolute);
        if (!next || next.project !== project)
            return;
        target = next.url;
    }
    else {
        if (tag !== "select" || !input.text || !await matches(handle, "self::select"))
            return;
        const name = await handle.getAttribute("name");
        const field = fields.find(f => f === name);
        if (!field || !isMacBrowserReviewTarget({ action, field, kind: kind(field), value: input.text }))
            return;
        // The shared validator permits only a closed vocabulary of option values.
        if (!await matches(handle, `count(option[@value='${input.text}' and not(@disabled)])=1`))
            return;
        target = new URL(raw);
        target.searchParams.set(field, input.text);
    }
    const changes = fields.filter(key => target.searchParams.get(key) !== url.searchParams.get(key));
    if (changes.length !== 1)
        return;
    const field = changes[0];
    const value = target.searchParams.get(field);
    if (!value || (field === "page" && Math.abs(Number(value) - Number(url.searchParams.get(field) ?? 1)) !== 1))
        return;
    return { action, ref, field, value, kind: kind(field), origin: url.origin, project,
        projectHash: createHash("sha256").update(url.pathname).digest("hex"), href: target.href };
}
// Playwright routing alone does not intercept subsequent hops of a redirect.
export async function navigateIssues(page, href, current, signal) {
    const cdp = await page.context().newCDPSession(page);
    let sent = false;
    let accepted = false;
    let blocked = false;
    try {
        const { frameTree } = await cdp.send("Page.getFrameTree");
        cdp.on("Fetch.requestPaused", event => {
            const { requestId, request, responseStatusCode: status, responseHeaders: headers } = event;
            const exact = current() && !signal.aborted && event.frameId === frameTree.frame.id
                && request.url === href && request.method === "GET" && !event.responseErrorReason;
            const allow = exact && (status === undefined ? !sent : sent && !accepted && status === 200
                && headers?.some(h => /^content-type$/i.test(h.name) && /^text\/html(?:;|$)/i.test(h.value))
                && !headers.some(h => /^(refresh|location|content-disposition)$/i.test(h.name)));
            if (!allow)
                blocked = true;
            else if (status === undefined)
                sent = true;
            else
                accepted = true;
            void (allow ? cdp.send("Fetch.continueRequest", { requestId })
                : cdp.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" })).catch(() => { });
        });
        await cdp.send("Fetch.enable", { patterns: [
                { resourceType: "Document", requestStage: "Request" }, { resourceType: "Document", requestStage: "Response" },
            ] });
        if (!current())
            invalid("Browser approval expired or target changed");
        await page.goto(href, { waitUntil: "domcontentloaded", signal });
        if (!accepted || page.url() !== href)
            invalid("Unexpected browser navigation");
    }
    catch (error) {
        await cdp.send("Page.stopLoading").catch(() => { });
        if (blocked)
            invalid("Unexpected browser navigation");
        throw error;
    }
    finally {
        await cdp.detach().catch(() => { });
    }
}
