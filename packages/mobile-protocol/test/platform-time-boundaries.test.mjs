import test from 'node:test';
import assert from 'node:assert/strict';
import { advancePlatformTime } from '../src/index.ts';

const maximum = Number.MAX_SAFE_INTEGER;
const anchorAt = (trustedNow, monotonicMs, wallClockMs = trustedNow) => ({ bootId: 'boundary-boot', trustedNow, monotonicMs, wallClockMs });

test('trusted UTC never falls at large monotonic values; integer arithmetic agrees with an independent BigInt oracle', () => {
  // A-11: all inputs are safe integers and zero elapsed must preserve this exact UTC.
  const regression = anchorAt(1_700_000_000_002, maximum, 1_699_999_500_002);
  const unchanged = advancePlatformTime(regression, { ...regression }, regression.trustedNow);
  assert.equal(unchanged.ok, true);
  assert.equal(unchanged.value.time.now, regression.trustedNow);
  assert.equal(unchanged.value.anchor.trustedNow, regression.trustedNow);

  for (const trusted of [0, 1, 1_700_000_000_002, maximum - 10, maximum]) {
    for (const [before, after] of [[0, 0], [0, 1], [maximum - 10, maximum], [maximum, maximum]]) {
      const anchor = anchorAt(trusted, before);
      const sample = { bootId: anchor.bootId, monotonicMs: after, wallClockMs: trusted };
      const exact = BigInt(trusted) + BigInt(after) - BigInt(before);
      const result = advancePlatformTime(anchor, sample, trusted);
      if (exact > BigInt(maximum)) {
        assert.deepEqual(result, { ok: false, error: 'auth/time-untrusted' });
      } else {
        assert.equal(result.ok, true);
        assert.equal(BigInt(result.value.time.now), exact);
        assert.ok(result.value.anchor.trustedNow >= trusted);
      }
    }
  }
});

test('extreme clock samples preserve the exact rollback tolerance and accumulated wall high water', () => {
  const anchor = anchorAt(maximum, maximum);
  const sample = rollback => ({ bootId: anchor.bootId, monotonicMs: maximum, wallClockMs: maximum - rollback });
  assert.equal(advancePlatformTime(anchor, sample(5000), maximum).ok, true);
  assert.deepEqual(advancePlatformTime(anchor, sample(5001), maximum), { ok: false, error: 'auth/time-untrusted' });
  const first = advancePlatformTime(anchor, sample(3000), maximum);
  assert.equal(first.value.anchor.wallClockMs, maximum);
  assert.deepEqual(advancePlatformTime(first.value.anchor, sample(6000), maximum), { ok: false, error: 'auth/time-untrusted' });
  assert.deepEqual(advancePlatformTime(anchor, { ...sample(0), monotonicMs: maximum - 1 }, maximum), { ok: false, error: 'auth/time-untrusted' });
});
