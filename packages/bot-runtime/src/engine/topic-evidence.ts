import type { BotSchedule } from '@dsh-mobile/protocol';
import { detectMemoryInjection, detectMemorySecret } from '../memory-guard.ts';

/** Quote a unique first-party statement from the already visible part of this topic. */
export function topicStatement(question: string, statements: readonly string[]) {
  const minutes = /(?:会议纪要|会议记录).{0,16}(?:谁|哪位).{0,12}(?:跟进|负责|落实)/u.test(question);
  const choice = /(?:刚才|之前|当时|原来|刚刚).{0,30}(?:选|定).{0,8}(?:颜色|配色|方案|款式)/u.test(question);
  if (!minutes && !choice) return;
  const matches = statements.flatMap(text => {
    if (text.length > 4096 || detectMemoryInjection(text) || detectMemorySecret(text).rejected) return [];
    if (minutes) {
      if (!/^(?:会议纪要|会议记录)\s*[:：\n]/u.test(text)) return [];
      return text.split(/[\r\n。]+/u).filter(line => /负责|跟进|落实/u.test(line));
    }
    const decision = /^([\p{L}\d]{2,24}?)(?:的)?(颜色|配色|方案|款式)(?:我|我们)?(?:选择?|定)(?:了|用)?([\p{L}\d]{1,20})[。！!]?$/u.exec(text.trim());
    return decision && question.includes(decision[1]!) && question.includes(decision[2]!) ? [text] : [];
  });
  if (matches.length !== 1 || matches[0]!.length > 160) return '没有找到唯一的原文依据，请指定要核对的消息。';
  return `你在本话题${minutes ? '提供的纪要中' : ''}写过「${matches[0]!.replace(/[\p{Cc}\p{Cf}「」]/gu, ' ')}」`;
}

export function reminderStatus(rows: readonly BotSchedule[], zone: string, now: number) {
  const local = new Intl.DateTimeFormat('sv-SE', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const tomorrow = new Date(Date.parse(`${local.format(now).slice(0, 10)}T00:00Z`) + 86400000).toISOString().slice(0, 10);
  const [row] = rows;
  if (rows.length !== 1 || !row?.runAt || row.cron || row.status !== 'active' || row.lastFireAt !== undefined
    || row.runAt <= now || !local.format(row.runAt).startsWith(tomorrow) || Number(local.format(row.runAt).slice(11, 13)) >= 12
    || !/提醒/u.test(row.name ?? '')) return '还不能确认是哪条提醒或是否触发，请核对原定时任务。';
  return `本话题的提醒已设在 ${local.format(row.runAt)}（${zone}），尚未触发。`;
}
