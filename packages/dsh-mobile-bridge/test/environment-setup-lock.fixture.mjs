// Child process for the setup run lock tests. Talks only over IPC; it holds the lock until told to release.
// Usage: node environment-setup-lock.fixture.mjs <journalDir> <runId>
import { lockSetupRun } from '../src/environment-setup-journal.ts';

if (process.argv[2] === '--sleep') {
  process.send?.({ type: 'ready' });
  setInterval(() => {}, 1 << 30);
} else {
  const [dir, runId] = process.argv.slice(2);
  let unlock;
  process.on('message', async message => {
    if (message === 'go') {
      const got = await lockSetupRun(dir, runId);
      if (!got) {
        process.send?.({ type: 'result', acquired: false }, () => process.exit(0));
        return;
      }
      unlock = got;
      process.send?.({ type: 'result', acquired: true });
    } else if (message === 'release') {
      await unlock?.();
      process.send?.({ type: 'released' }, () => process.exit(0));
    } else if (message === 'exit') {
      process.exit(0);
    }
  });
  process.send?.({ type: 'ready' });
}
