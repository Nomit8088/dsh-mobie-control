/**
 * Unit tests for the whale-maid avatar state machine
 * (`apps/mobile/src/ui/brand/avatar-state.ts`).
 *
 * The avatar is the app's assistant identity, so its rules decide what the user
 * believes the agent is doing. These tests pin the precedence order: an offline
 * host can never look "working", anything waiting on the user outranks activity,
 * and a finished turn does not mask a live one.
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  AVATAR_MOTION,
  AVATAR_RULES,
  AVATAR_STATES,
  avatarMoodFromSignals,
  avatarSignalsOf,
  avatarStateFor,
  badgeLabel,
  motionPeriod,
} from "../src/ui/brand/avatar-state.ts";

const online = { online: true };

test("every mood has a state entry with a label and accent", () => {
  for (const [mood, state] of Object.entries(AVATAR_STATES)) {
    assert.equal(state.mood, mood);
    assert.match(state.label, /\S/, `${mood} needs a label`);
    assert.match(state.accent, /^#[0-9A-Fa-f]{6}$/, `${mood} needs a hex accent`);
  }
});

test("offline outranks every other signal", () => {
  const state = avatarStateFor({
    online: false,
    pendingKinds: ["approval", "question"],
    streaming: true,
    reasoning: true,
    searching: true,
    failed: true,
    finished: true,
  });
  assert.equal(state.mood, "sleeping");
});

test("approval outranks question, activity and outcomes", () => {
  assert.equal(avatarStateFor({ ...online, pendingKinds: ["approval", "question"], streaming: true }).mood, "approval");
  assert.equal(avatarStateFor({ ...online, pendingKinds: ["question"], streaming: true }).mood, "question");
});

test("activity outranks the last outcome", () => {
  assert.equal(avatarStateFor({ ...online, streaming: true, finished: true }).mood, "working");
  assert.equal(avatarStateFor({ ...online, reasoning: true, finished: true }).mood, "thinking");
  assert.equal(avatarStateFor({ ...online, searching: true, reasoning: true }).mood, "searching");
});

test("a quiet connection is idle, not sleeping", () => {
  assert.equal(avatarStateFor(online).mood, "idle");
  assert.equal(avatarStateFor({ ...online, failed: true }).mood, "error");
  assert.equal(avatarStateFor({ ...online, finished: true }).mood, "finished");
});

test("rule list and code walk agree for every signal combination", () => {
  // Exhaustive: 8 independent booleans. The HTML preview walks the same rule
  // list with this exact data, so an exhaustive agreement check is what keeps
  // the two surfaces from disagreeing.
  const keys = [
    "offline",
    "pendingApproval",
    "pendingQuestion",
    "failed",
    "searching",
    "reasoning",
    "streaming",
    "finished",
  ];
  for (let mask = 0; mask < 1 << keys.length; mask++) {
    const signals = Object.fromEntries(keys.map((key, index) => [key, (mask & (1 << index)) !== 0]));
    const expected = (() => {
      for (const rule of AVATAR_RULES) {
        if (rule.signal === "default") return rule.mood;
        if (signals[rule.signal]) return rule.mood;
      }
      throw new Error("unreachable");
    })();
    assert.equal(avatarMoodFromSignals(signals), expected, `mask ${mask}`);

    // The same combination expressed as app signals must resolve identically.
    const appSignals = {
      online: !signals.offline,
      pendingKinds: [
        ...(signals.pendingApproval ? ["approval"] : []),
        ...(signals.pendingQuestion ? ["question"] : []),
      ],
      failed: signals.failed,
      searching: signals.searching,
      reasoning: signals.reasoning,
      streaming: signals.streaming,
      finished: signals.finished,
    };
    assert.deepEqual(avatarSignalsOf(appSignals), signals, `signals disagree for mask ${mask}`);
    assert.equal(avatarStateFor(appSignals).mood, expected, `mask ${mask}`);
  }
});

test("badges describe the mood without inventing one", () => {
  assert.equal(badgeLabel(AVATAR_STATES.approval), "!");
  assert.equal(badgeLabel(AVATAR_STATES.question), "?");
  assert.equal(badgeLabel(AVATAR_STATES.working), "···");
  assert.equal(badgeLabel(AVATAR_STATES.idle), undefined);
  assert.equal(badgeLabel(AVATAR_STATES.sleeping), undefined);
});

test("every mood moves, and no two urgent moods share a rhythm", () => {
  // A still avatar reads as a broken render, so every mood animates.
  for (const [mood, state] of Object.entries(AVATAR_STATES)) {
    assert.notEqual(state.motion.kind, "none", `${mood} must move`);
    assert.ok(state.motion.period > 0, `${mood} needs a period`);
    assert.equal(motionPeriod(state), state.motion.period, `${mood} period must be exposed`);
  }

  // Amplitude stays small: these render dozens of times in a scrolling list.
  for (const [mood, motion] of Object.entries(AVATAR_MOTION)) {
    if (motion.kind === "tilt") {
      assert.ok(motion.amplitude <= 8, `${mood} tilt must stay under 8deg`);
    } else {
      assert.ok(motion.amplitude <= 0.1, `${mood} amplitude must stay under 10%`);
    }
  }
});

test("motion kind matches the intent of each mood", () => {
  assert.equal(AVATAR_MOTION.approval.kind, "bounce", "an approval should nudge");
  assert.equal(AVATAR_MOTION.searching.kind, "scan", "searching should look around");
  assert.equal(AVATAR_MOTION.question.kind, "tilt", "a question should tilt");
  assert.equal(AVATAR_MOTION.error.kind, "shake", "an error should shudder");
  assert.equal(AVATAR_MOTION.finished.kind, "pop", "finishing should pop");
  // Work breathes faster than idle, so "busy" is visible without a badge.
  assert.ok(
    AVATAR_MOTION.working.period < AVATAR_MOTION.idle.period,
    "working must breathe faster than idle",
  );
  assert.ok(
    AVATAR_MOTION.approval.period < AVATAR_MOTION.working.period,
    "an approval must be more urgent than steady work",
  );
  assert.ok(
    AVATAR_MOTION.sleeping.period > AVATAR_MOTION.idle.period,
    "sleeping must be the slowest",
  );
});

test("a held motion reports no loop period", () => {
  assert.equal(motionPeriod({ ...AVATAR_STATES.idle, motion: { kind: "none", period: 0, amplitude: 0 } }), undefined);
});

test("the serialised preview payload carries every motion field", () => {
  // The HTML preview walks AVATAR_MOTION as data (it cannot import this module),
  // so anything the renderer needs must survive JSON serialisation unchanged.
  const payload = JSON.parse(JSON.stringify({ avatars: AVATAR_STATES, rules: AVATAR_RULES }));
  for (const [mood, state] of Object.entries(payload.avatars)) {
    assert.equal(typeof state.accent, "string", `${mood} accent`);
    assert.equal(typeof state.label, "string", `${mood} label`);
    assert.equal(typeof state.motion.kind, "string", `${mood} motion kind`);
    assert.equal(typeof state.motion.period, "number", `${mood} motion period`);
    assert.equal(typeof state.motion.amplitude, "number", `${mood} motion amplitude`);
    assert.ok(state.motion.period > 0, `${mood} motion period must be positive`);
  }
  // Every motion kind the app renders must have a CSS counterpart in the preview.
  const kinds = new Set(Object.values(payload.avatars).map((state) => state.motion.kind));
  assert.deepEqual(
    [...kinds].sort(),
    ["bounce", "breathe", "pop", "scan", "shake", "tilt"],
    "preview CSS defines exactly these motion-* classes",
  );
});
