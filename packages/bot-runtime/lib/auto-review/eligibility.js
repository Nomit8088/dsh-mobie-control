import { createHash } from "node:crypto";
import { parseMacBrowserAction, parseMacBrowserEvidence } from "@dsh-mobile/protocol";
import { detectMemoryInjection, detectMemorySecret } from "../memory-guard.js";
// Only recognize an explicit list request. Unknown qualifiers (including negations,
// quotes and requests to ask first) must not be stripped before matching.
function issueListIntent(text, project) {
    const request = text.normalize("NFKC").trim()
        .replaceAll(`https://gitlab.com/${project}/-/issues`, " GitLab issues ")
        .replaceAll(`gitlab.com/${project}`, " GitLab ")
        .replaceAll(project, " 项目 ")
        .replace(/[, ]*(?:发布|提交|发送)前(?:让|给)?我(?:看一下|看看|预览|确认)[。.!]?$/u, "")
        .replace(/[, ]*(?:并)?(?:汇总|整理|总结)(?:到|至)\s*#\d+[。.!]?$/u, "")
        .toLowerCase().replace(/^(?:请|帮我|请帮我)?\s*(?:使用|用|通过|在)\s*mac\s*(?:专属浏览器|浏览器|上)?/u, "");
    if (!/\bgitlab(?:\.com)?\b/u.test(request) || !/议题|\bissues?\b/u.test(request))
        return;
    if (!/查|浏览|列出|筛选|搜索|翻页|\b(?:list|show|check|find|search|browse|filter)\b/u.test(request))
        return;
    const remainder = request
        .replace(/\b(?:gitlab(?:\.com)?|issues?|please|list|show|check|find|search|browse|filter|the|all|open|closed|assigned to me|created by me|in|on|my|project|this week|today|and|sort|by|updated|created|date|ascending|descending|page|next)\b/gu, "")
        .replace(/请|帮我|给我|查一下|查询|查找|查看|检查|查|浏览|列出|展示|搜索|筛选|排序|翻页|下一页|所有|全部|本周|这周|今天|最近|当前|这个|项目|议题|列表|分配给我|分给我|指派给我|我创建|未关闭|已关闭|开放|创建时间|更新时间|倒序|正序|升序|降序|并按|按|在|中|上|里|的|并|和|[ ,。.!]/gu, "");
    if (remainder)
        return;
    const assigned = /分配给我|分给我|指派给我|assigned to me/u.test(request);
    const created = /我创建|created by me/u.test(request);
    const open = /未关闭|开放|\bopen\b/u.test(request);
    const closed = /已关闭|\bclosed\b/u.test(request);
    const all = /所有|全部|\ball\b/u.test(request);
    if ((assigned && created) || (open && closed))
        return;
    // An ordering is only unambiguous with both the column and direction.
    const byCreated = /创建时间|\bby created\b/u.test(request);
    const byUpdated = /更新时间|\bby updated\b/u.test(request);
    const asc = /正序|升序|\bascending\b/u.test(request);
    const desc = /倒序|降序|\bdescending\b/u.test(request);
    let sort;
    if (byCreated || byUpdated || asc || desc || /排序|\bsort\b/u.test(request)) {
        if (byCreated === byUpdated || asc === desc)
            return;
        if (byCreated && desc)
            return; // `created_date` does not prove direction.
        sort = byUpdated ? (asc ? "updated_asc" : "updated_desc") : "created_asc";
    }
    return {
        resource: "gitlab_issues",
        scope: assigned ? "assigned_to_me" : created ? "created_by_me" : all ? "all" : undefined,
        state: open ? "opened" : closed ? "closed" : all ? "all" : undefined,
        sort,
    };
}
/** Reused on every turn grant hit, even when no model call is required. */
export function reviewCandidate(userIntent, rawEvidence, rawAction) {
    const evidence = parseMacBrowserEvidence(rawEvidence);
    const action = parseMacBrowserAction(rawAction, "runtime");
    if (!evidence || !action)
        return "insufficient_evidence";
    const now = Date.now();
    if (evidence.expiresAt <= now || evidence.expiresAt > now + 300_000)
        return "stale";
    if (evidence.origin !== "https://gitlab.com"
        || evidence.projectHash !== createHash("sha256").update(`/${evidence.project}/-/issues`).digest("hex")
        || action.action !== evidence.action || action.ref !== evidence.ref
        || (action.tabId !== undefined && action.tabId !== evidence.tabId)
        || Object.keys(action).some(key => !["action", "ref", "tabId", "text"].includes(key))
        || (action.action === "select" ? action.text !== evidence.value : action.text !== undefined))
        return "out_of_scope";
    if (typeof userIntent !== "string" || !userIntent || userIntent.length > 512)
        return "uncertain";
    if (detectMemorySecret(userIntent).rejected || detectMemoryInjection(userIntent))
        return "sensitive";
    const intent = issueListIntent(userIntent, evidence.project);
    if (!intent)
        return "uncertain";
    const { action: operation, field, kind, value } = evidence;
    if (field !== "page" && intent[field] !== value)
        return "out_of_scope";
    // Never spread either input into the model prompt. In particular, no project,
    // user text, URL, label, ref, hash, token, screenshot or concrete page number.
    return { evidence, action, prompt: { intent, operation, kind, field, ...(field === "page" ? {} : { value }) } };
}
