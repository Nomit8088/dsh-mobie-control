import type { BotSchedule } from '@dsh-mobile/protocol';
/** Quote a unique first-party statement from the already visible part of this topic. */
export declare function topicStatement(question: string, statements: readonly string[]): string | undefined;
export declare function reminderStatus(rows: readonly BotSchedule[], zone: string, now: number): string;
