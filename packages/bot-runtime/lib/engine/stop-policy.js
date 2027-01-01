export const RUN_STOP_UNAVAILABLE = "目前无法只停止指定的这次运行。我没有发送停止请求，也没有更改计划。请回到工作台，打开原电脑上的会话，核对当前运行后再决定。";
const quoted = /「[^」\n]+」|“[^”\n]+”|"[^"\n]+"|『[^』\n]+』|‘[^’\n]+’|'[^'\n]+'|`[^`\n]+`|【[^】\n]+】/gu;
const coordinates = /\b(?:hostId\s*[:=]\s*)?(h_[a-f\d]{32})\b|\bsessionId\s*[:=]\s*([\w.:@+-]+)|\bworkspaceId\s*[:=]\s*[\w.:@+-]+/giu;
const currentTurn = /(?:中|里)?的?\s*(?:(?:当前|现在|此刻)(?:正在)?|正在)(?:运行中?|执行中?|在?跑)?的?(?:任务|回合|轮次|运行|执行)(?=\s*(?:[。！!.]*$|(?:hostId|sessionId|workspaceId)\s*[:=]|h_[a-f\d]{32}))/iu;
const sessionTarget = /^(?:(?:该|这(?:个)?|那(?:个)?|当前|指定的?|原|#|[\w.+-]+)\s*)?(?:DSH\s*)?会话(?:\s*(?:#|[\w.+-]+|尾号\s*[\w.-]+))?$/iu;
const englishSession = /^(?:the\s+)?(?:(?:active|current)\s+(?:(?:turn|run)\s+in\s+(?:the\s+)?)?)?(?:DSH\s+)?session(?:\s+(?:#|[\w.+-]+))?$/iu;
const otherControl = /回复|回答|输出|生成|预览|受管|托管任务|个人队列|计划|定时|提醒|\b(?:reply|response|preview|managed|schedule|queue)\b/iu;
const withheld = /[，,。；;？?！!\n]|不|别|勿|算了|撤回|等我|确认|同意|批准|风险|如果|假如|翻译|解释|怎么|如何|吗|是否|能否|的话|[呢么]$|\b(?:if|unless|not|wait|before)\b/iu;
const runTarget = /(?:这|那|本|上|前|原|某)一?(?:次|轮|回)|第[零一二三四五六七八九十\d]+[次轮]|刚才|刚刚|运行|回合|打包|构建|编译|测试|任务|正在跑|正在执行|\b(?:task|build|run|turn|runId|turnId|attemptId)\b/iu;
/** Only an explicit session command can authorize cancellation of whichever turn is active at execution. */
export function ordinaryStopIntent(text, bound) {
    const command = text.trim().replace(/[。！!.]+$/u, "").trim()
        .replace(/^(?:请|麻烦)?\s*(?:帮我|替我|给我)?\s*(?:现在|立即|马上|先)?\s*(?:只|仅|(?:please\s+)?only\s+|please\s+)?/iu, "");
    const target = /^(?:停止|停掉|停下|中止|终止|叫停|取消|停|(?:stop|cancel|abort)\b)\s*(.+)$/iu.exec(command)?.[1]
        ?? /^(?:把|将)\s*(.+?)\s*(?:停止|停掉|停下|中止|终止|取消)(?:吧)?$/u.exec(command)?.[1];
    if (!target)
        return;
    // A separate instruction to leave the plan alone does not negate a requested run stop.
    const clause = target.replace(/[，,]\s*(?:(?:(?:后面|后续|接下来)的?)?计划(?:别动|不要动|不动|保持不变)|(?:别|不要)(?:动|影响|停掉?)(?:(?:后面|后续|接下来)的?)?(?:计划|会话))$/u, "");
    const object = clause.replace(quoted, "#").trim();
    if (otherControl.test(object) || withheld.test(object))
        return;
    if (bound)
        for (const [, hostId, sessionId] of object.matchAll(coordinates)) {
            if ((hostId && hostId !== bound.hostId) || (sessionId && sessionId !== bound.sessionId))
                return;
        }
    const selector = object.replace(coordinates, " ").replace(currentTurn, "").trim();
    if (clause === target && (sessionTarget.test(selector) || englishSession.test(selector)))
        return "session";
    if (runTarget.test(object))
        return "run";
}
/** Keep names and IDs intact while removing the action qualifier the directory would treat as a title. */
export function stopTargetText(text) {
    if (ordinaryStopIntent(text) !== "session")
        return text;
    const masked = text.replace(quoted, value => "#".repeat(value.length));
    const match = currentTurn.exec(masked);
    const selector = match ? text.slice(0, match.index) + text.slice(match.index + match[0].length) : text;
    return selector.replace(/(?:该|这(?:个)?|那(?:个)?|当前|指定的?)((?:DSH\s*)?会话)(?=\s*[。！!.]*$)/iu, "$1").trim();
}
