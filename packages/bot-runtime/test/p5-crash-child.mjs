import assert from 'node:assert/strict';
import { isMainThread, workerData } from 'node:worker_threads';
import { openNode, openPair, scope } from './p5-crash-fixture.mjs';

if (!isMainThread) {
  const node = openNode(workerData, () => []);
  const { ref } = node.original('message');
  const changed = { code: 'dsh/target-changed' };
  await assert.rejects(node.tasks.send(scope, ref.taskId, node.sources, assert.fail), changed);
  await assert.rejects(node.tasks.status(scope, ref, node.sources, assert.fail), changed);
  node.db.close();
  process.exit(0);
}

const [dir, kind, point, history] = process.argv.slice(2);
function cut(actual, stage) {
  if (actual === kind && point === stage) process.kill(process.pid, 'SIGKILL');
}
const pair = await openPair(dir, cut, history);
// Kill inside the node's autocommit UPDATE, before SQLite can commit the receipt.
if (point === 'node-update') {
  pair.db.function('interrupt_node', actual => { cut(actual, point); return 0; });
  pair.db.exec(`CREATE TEMP TRIGGER interrupt_update AFTER UPDATE OF receipt ON task_commands
    BEGIN SELECT interrupt_node(NEW.kind); END`);
}
const begin = pair.host.journal.begin.bind(pair.host.journal);
pair.host.journal.begin = command => {
  const result = begin(command);
  assert.equal(result.fresh, true);
  cut(command.kind, 'host-intent');
  return result;
};
const record = pair.host.journal.record.bind(pair.host.journal);
pair.host.journal.record = (command, receipt) => {
  cut(command.kind, 'before-receipt');
  return record(command, receipt);
};
if (point === 'status') {
  const { ref } = pair.original(kind);
  await pair.status(ref, async (...args) => {
    const reply = await pair.lookup(...args);
    assert.equal(reply.phase, 'completed');
    process.send(ref);
    await new Promise(resolve => process.once('message', resolve));
    return reply;
  });
} else {
  await pair.send(await pair.prepare());
}
assert.fail(`missed ${kind}/${point}`);
