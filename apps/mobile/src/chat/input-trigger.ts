export type InputSelection = { start: number; end: number };
export type InputTrigger = InputSelection & { mark: "/" | "@"; query: string; quoted: boolean; leading: boolean };

/** Matches the DSH plain-draft detector, including URL and quoted-reference rules. */
export function inputTrigger(draft: string, selection: InputSelection): InputTrigger | null {
  const end = selection.end;
  if (selection.start !== end || end < 0 || end > draft.length) return null;
  const before = draft.slice(0, end);
  const quoted = /(?:^|\s)(@"([^"]*))$/u.exec(before);
  const reference = quoted ?? /(?:^|\s)(@([^\s]*))$/u.exec(before);
  if (reference) {
    const start = end - reference[1]!.length;
    return { mark: "@", query: reference[2]!, quoted: quoted !== null, start, end, leading: draft.search(/\S/) === start };
  }
  for (let start = end - 1; start >= 0; start--) {
    const char = draft.charAt(start);
    if (/\s/u.test(char)) return null;
    if (char !== "/") continue;
    const previous = draft.charAt(start - 1);
    if (/[\p{L}\p{N}_]/u.test(previous) || previous === "/") continue;
    if (previous === ":" && start >= 2 && !/\s/u.test(draft.charAt(start - 2))) continue;
    return { mark: "/", query: draft.slice(start + 1, end), quoted: false, start, end, leading: draft.search(/\S/) === start };
  }
  return null;
}

export function replaceTrigger(draft: string, trigger: InputTrigger, replacement: string): string {
  return draft.slice(0, trigger.start) + replacement + draft.slice(trigger.end);
}

export function rankInputCandidates<T extends { name: string }>(items: readonly T[], query: string): readonly T[] {
  const needle = query.toLowerCase();
  if (!needle) return items;
  const prefix: T[] = [];
  const fuzzy: T[] = [];
  for (const item of items) {
    const name = item.name.toLowerCase();
    if (name.startsWith(needle)) {
      prefix.push(item);
      continue;
    }
    let index = 0;
    for (const character of name) if (character === needle[index]) index++;
    if (index === needle.length) fuzzy.push(item);
  }
  return [...prefix, ...fuzzy];
}
