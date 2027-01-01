import type { BotWorkReadArgs } from '@dsh-mobile/protocol';

// Apply the same spelling normalization to the authorized projection and to the search term.
const spelling = (s: string) => s.normalize('NFKC').toLowerCase().trim()
  .replace(/\bandroid\b/gu, '安卓').replace(/(?:安卓\s*)?\bapk\b/gu, '安卓安装包').replace(/[ \t]+/gu, '');

export function matchingWork<T extends { row: { title: string; searchText?: string }; label: string }>(
  candidates: T[], hint: string, allowTypo: boolean,
) {
  const term = spelling(hint);
  const texts = candidates.map(({ row, label }) => spelling(`${label}\n${row.title}\n${row.searchText ?? ''}`));
  const exact = candidates.filter((_, i) => texts[i]!.includes(term));
  // A single interior typo can suggest a status lookup, never a file, number, host or version.
  if (exact.length || !allowTypo || !/^\p{Script=Han}{4,16}$/u.test(term)) return exact;
  const letters = [...term];
  const qualifier = /[零〇一二三四五六七八九十百千东西南北上下前后新旧早晚]/u;
  const variants = letters.slice(1, -2).flatMap((char, i) => qualifier.test(char) ? []
    : [letters.with(i + 1, `(?:(?!${qualifier.source})\\p{Script=Han})`).join('')]);
  if (!variants.length) return exact;
  const likely = new RegExp(variants.join('|'), 'u');
  return candidates.filter(({ row }) => likely.test(spelling(row.title)));
}

export const redo = /重(?:做|跑|新(?:跑|做|执行))/u;

export function focusConstraints(text: string) {
  const earlier = /(?:同一?台|这台|那台).{0,8}(?:早先|之前|上次|上一|前一)/u.test(text);
  const first = /(?:头一|第一|最早[的那一]*)(?:回|次|轮|版)|初版/u.test(text);
  const attempt = explicitChange(text) ?? text;
  const dated = /(?:今天|昨天|昨晚|今早|昨日|今日|\d{4}-\d{2}-\d{2}).{0,6}(?:版|重(?:做|跑|新(?:跑|做|执行)))/u.test(attempt);
  return { earlier, first, dated, singleRun: /(?:最[早新]|第[一二三四五六七八九十\d]+|[这那])(?:[这那一])?(?:轮|版|次)/u.test(text),
    latestRun: /最新(?:的|这|那|一)?(?:轮|次|一次尝试)/u.test(text),
    latestFinish: /(?:最近|最新|刚(?:才|刚)?)(?:有(?:了)?一[件项个笔](?:任务|工作)?(?:搞定|完成|做完|办妥)|(?:搞定|完成|做完|办妥)的(?:是)?(?:哪|那)一?[件项个笔])/u.test(text),
    evening: /昨晚|昨天晚上|昨日晚上|今晚|今天晚上/u.test(text),
    unfinished: /没(?:有)?(?:干|做|办|搞|弄|处理)?完|未完成|没结束/u.test(text),
    multiHost: /(?:多|两|[2-9])台(?:电脑|主机|机器).{0,4}(?:一起|同时|协同|共同)/u.test(text),
    redo: redo.test(attempt) && !/(?:不要|不是|不用|别|禁止|无需)(?:再)?重/u.test(attempt) };
}

export function explicitChange(text: string) {
  return /(?:不对|不是.{1,40}?,|我(?:问|指|说)的是|改问|改查|换成)(.*)$/u.exec(text)?.[1];
}

export function continuesWork(text: string) {
  return /^(?:那|那么|所以)?(?:现在|这会儿?|刚才那个|刚刚?那台慢的|它|那件事|这件事|那个任务|那项任务)(?:怎么样|好[了没]|做完|有进展|还在跑|到哪一步)?[了吗没呢啊呀?。!]*$/u.test(text);
}

export function constrainPeriod(text: string, query: BotWorkReadArgs, zone: string, now: number): BotWorkReadArgs | null {
  const { period } = query;
  const relative = /昨天|昨日|昨晚|今天|今日|今早|今晨/u.exec(text)?.[0];
  const week = /(上|这|本)(?:一)?(?:周|星期|礼拜)/u.exec(text);
  if (!relative && !week) return query;
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const day = (offset: number) => {
    const date = new Date(today);
    date.setUTCDate(date.getUTCDate() + offset);
    return date.toISOString().slice(0, 10);
  };
  if (week) {
    const start = -((new Date(today).getUTCDay() + 6) % 7) - (week[1] === '上' ? 7 : 0);
    const fromDay = day(start), untilDay = day(start + 7);
    if (!period && query.hint && !relative && /(?:周|星期|礼拜)(?:我)?(?:让你|请你|托你|叫你|交代|安排|委托|派发)/u.test(text)) {
      return { ...query, period: { basis: 'assigned', fromDay, untilDay } };
    }
    return period && 'fromDay' in period && period.fromDay === fromDay && period.untilDay === untilDay ? query : null;
  }
  if (!period) return null;
  const yesterday = relative!.startsWith('昨');
  const offset = yesterday ? -1 : 0;
  const matches = 'day' in period ? period.day === day(offset) || period.day === (yesterday ? 'yesterday' : 'today')
    : period.fromDay === day(offset) && period.untilDay === day(offset + 1);
  return matches ? query : null;
}
