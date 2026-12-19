import { detectMemoryInjection, detectMemorySecret } from "./memory-guard.js";
import { instructionOf, permitsDelegation } from "./engine/turn-intent.js";
const route = /^(?:请|麻烦)?(?:用|让|通过|交给)?(?:普通派发|个人队列|受管任务|电脑|DSH)(?:新建会话|发送|派发)?/iu;
const follow = /^(?:长期|持续|多轮|定期|分阶段|按阶段|每阶段)(?:跟进|跟踪|追踪)(.*)$/u;
const report = /^(?:长期|持续|多轮|定期|分阶段|按阶段|每阶段)(?:向我)?(?:汇报|反馈|报告|同步)(?:进度|进展|结果|情况)?$/u;
const work = /^(?:分阶段|按阶段)?(?:完成|修复|优化|改进|开发|实现|验证|重构|处理|排查|修改|适配|推进)(.+)$/u;
// Match an explicit request in the user's own message. A tool description or receipt cannot supply it.
export function followUpTitle(text) {
    if (!text || text.length > 512 || detectMemoryInjection(text) || detectMemorySecret(text).rejected)
        return;
    if (instructionOf(text) !== text || !permitsDelegation(text) || /[\n「」“”"『』]|示例|例句|举例|引用|转述|翻译|取消|停止|无需|不需要|不用|不必|不要|别再|免了|算了/u.test(text))
        return;
    const clauses = text.trim().replace(route, "").split(/[，,、。！!；;：:]|(?:并且|并|同时)(?=长期|持续|多轮|定期|分阶段|按阶段|每阶段)/u);
    let ongoing = false;
    let target = "";
    for (const part of clauses) {
        const clause = part.trim().replace(/^(?:并|请|麻烦)?(?:帮我)?/u, "");
        if (!clause || clause === "新建会话")
            continue;
        const request = follow.exec(clause);
        if (request || report.test(clause)) {
            ongoing = true;
            if (request) {
                const subject = request[1].replace(/(?:并|和)(?:向我)?(?:反馈|汇报|报告|同步)(?:进度|进展|结果)?$/u, "").trim();
                if (target && subject && subject !== target && !/^(?:此事|进度|进展|结果|该任务)$/u.test(subject))
                    return;
                target ||= subject;
            }
        }
        else {
            const task = work.exec(clause);
            if (!task)
                return;
            target ||= task[1];
        }
    }
    target = target.trim().replace(/(?:并|和)(?:验证|测试|回归)$/u, "");
    if (!ongoing || !target)
        return;
    return /^\p{Script=Han}{2,16}$/u.test(target) && !/密码|口令|密钥|私钥|凭据|令牌|验证码|机密|隐私|账号|电话|邮箱/u.test(target)
        ? target : "电脑任务";
}
