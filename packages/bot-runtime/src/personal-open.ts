import type { DatabaseSync } from 'node:sqlite';
import { BotError } from '@dsh-mobile/protocol';

/** One original user turn can open or join at most one personal conversation.
 * Keep the reservation even if the reply is lost. Never retry a host write. */
export class PersonalOpen {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS personal_open (
      account TEXT NOT NULL, bot TEXT NOT NULL, turn TEXT NOT NULL, destination TEXT NOT NULL,
      session TEXT, PRIMARY KEY(account,bot,turn)) STRICT`);
  }

  reserve(account: string, bot: string, turn: string, destination: string) {
    const result = this.db.prepare('INSERT INTO personal_open(account,bot,turn,destination) VALUES(?,?,?,?) ON CONFLICT DO NOTHING')
      .run(account, bot, turn, destination);
    if (result.changes !== 1) throw new BotError('dsh/result-unknown');
  }

  bind(account: string, bot: string, turn: string, destination: string, session: string) {
    const result = this.db.prepare('UPDATE personal_open SET session=? WHERE account=? AND bot=? AND turn=? AND destination=? AND session IS NULL')
      .run(session, account, bot, turn, destination);
    if (result.changes !== 1) throw new BotError('dsh/result-unknown');
  }

  purge(bot: string | null, account: string) {
    this.db.prepare('DELETE FROM personal_open WHERE account=? AND (? IS NULL OR bot=?)').run(account, bot, bot);
  }
}
