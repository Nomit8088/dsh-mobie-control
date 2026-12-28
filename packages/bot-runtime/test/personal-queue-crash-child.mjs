import { appendFileSync, readFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PersonalQueue } from '../lib/personal-queue.js';

const {dir, point, actor, requests} = JSON.parse(readFileSync(0, 'utf8'));
const db = new DatabaseSync(join(dir, 'ledger.sqlite'));
db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL');
const queue = new PersonalQueue(db);
queue.attach({
  personalEpoch: () => 'a',
  async personal(_actor, _host, request) {
    if (request.action === 'observe') return {observation:{state:'idle',cursor:'c1',nativePending:false}};
    appendFileSync(join(dir, 'host.jsonl'), JSON.stringify(request) + '\n', {flush:true});
    if (point === 'sending') { writeSync(1, point); process.kill(process.pid, 'SIGKILL'); }
    if (point === 'unknown') throw new Error('response lost');
    return {accepted:true};
  },
});
for (const request of requests) await queue.request(actor, request);
await queue.tick();
writeSync(1, point);
process.kill(process.pid, 'SIGKILL');
