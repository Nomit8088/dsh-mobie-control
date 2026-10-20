/**
 * Fixture replay tests for the chat reducer (S29).
 *
 * - replays every synthetic fixture in `tools/reducer-fixtures/samples/`
 *   through the reducer and runs the shared `verifyRealSession` parity checks;
 * - replays real session fixtures from `tools/reducer-fixtures/real/` when they
 *   exist (written by e2e-dev; this test only reads them). When the directory is
 *   empty the real-session tests are skipped with an explicit message.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyRealSession } from "../../../tools/reducer-fixtures/verify.mjs";
import { extractToolResult } from "../src/chat/parse.ts";
import {
  listFixtures,
  loadFixture,
  replayFixture,
  replayFixtureFile,
  summarizeState,
} from "../../../tools/reducer-fixtures/replay.mjs";

const fixturesRoot = fileURLToPath(new URL("../../../tools/reducer-fixtures/", import.meta.url));
const samplesDirectory = join(fixturesRoot, "samples");
const realDirectory = join(fixturesRoot, "real");

const sampleFiles = await listFixtures(samplesDirectory);
const realFiles = await listFixtures(realDirectory);

test("synthetic fixture samples exist and are discoverable", () => {
  assert.ok(sampleFiles.length >= 6, "expected at least six sample fixtures, found " + sampleFiles.length);
});

for (const file of sampleFiles) {
  const name = file.replace(/^.*[\\/]/, "");
  test("sample fixture replay: " + name, async () => {
    const { fixture, result, summary } = await replayFixtureFile(file);
    assert.equal(summary.duplicateSeqs.length, 0, "duplicate item seqs");
    assert.equal(summary.orderOk, true, "items must be ordered by seq");
    assert.equal(summary.resyncRequired, 0, "sample fixtures must replay without resync");
    assert.notEqual(summary.lastSeq, null);
    // The fixture's own `expect` block is enforced by the shared verifier.
    const report = verifyRealSession(fixture);
    const failed = report.assertions.filter((assertion) => !assertion.ok);
    assert.deepEqual(failed, [], "parity assertions failed: " + JSON.stringify(failed));
    assert.ok(result.rawEvents.length > 0);
  });
}

test("applying the same snapshot twice never duplicates rows", async () => {
  const fixture = await loadFixture(join(samplesDirectory, "r1-reconnect-mid-stream.json"));
  const opening = fixture.steps[0];
  const replayed = replayFixture(fixture);
  // Re-subscribe re-applies the opening snapshot before the live frames: the
  // final window must equal a single replay (no duplicated rows).
  const resubscribed = replayFixture({
    ...fixture,
    steps: [opening, opening, ...fixture.steps.slice(1)],
  });
  assert.deepEqual(
    resubscribed.state.items.map((item) => item.seq),
    replayed.state.items.map((item) => item.seq),
  );
  assert.deepEqual(summarizeState(resubscribed.state).duplicateSeqs, []);
  assert.deepEqual(summarizeState(resubscribed.state).items, summarizeState(replayed.state).items);
});

test("replayed reconnect fixture keeps the assistant settlement once", async () => {
  const { result } = await replayFixtureFile(join(samplesDirectory, "r1-reconnect-mid-stream.json"));
  const state = result.state;
  const assistantRows = state.items.filter((item) => item.kind === "assistant");
  assert.equal(assistantRows.length, 2);
  assert.deepEqual(assistantRows.map((item) => item.seq), [4, 11]);
  assert.equal(state.streaming, undefined, "step/end retires the retained transient row");
  assert.equal(state.lastSeq, 13);
});

test("compaction fixture removes the shadowed rows and keeps one checkpoint notice", async () => {
  const { result } = await replayFixtureFile(join(samplesDirectory, "compaction-replace.json"));
  const state = result.state;
  assert.deepEqual(state.items.map((item) => item.kind), ["notice", "user", "assistant"]);
  assert.equal(state.items[0].text, "Summary of earlier conversation");
  assert.equal(state.items.filter((item) => item.kind === "assistant").length, 1);
});

test("tools fixture pairs both calls and flags the failure card", async () => {
  const { result } = await replayFixtureFile(join(samplesDirectory, "tools-unknown-truncated.json"));
  const tools = result.state.items.filter((item) => item.kind === "tool");
  assert.equal(tools.length, 2);
  assert.equal(tools[0].status, "done");
  assert.equal(tools[1].status, "error");
  assert.equal(result.state.unknownEvents, 1);
  assert.equal(result.state.truncatedEvents, 1);
});

test("verifyRealSession accepts a plain record window", () => {
  const fixturePath = join(samplesDirectory, "history-prepend-dedupe.json");
  const fixturePromise = loadFixture(fixturePath);
  return fixturePromise.then((fixture) => {
    const snapshotStep = fixture.steps.find((step) => step.kind === "snapshot");
    const records = snapshotStep.snapshot.records;
    const report = verifyRealSession(records);
    assert.equal(report.ok, true);
    assert.equal(report.assertions.every((assertion) => assertion.ok), true);
    assert.equal(report.parity.assistantParity, true);
  });
});

test("fixture schema guard rejects unknown schemas", async () => {
  const { validateFixture } = await import("../../../tools/reducer-fixtures/capture.mjs");
  assert.deepEqual(validateFixture({ schema: "nope", steps: [] }), ['schema must be "dsh-mobile/reducer-fixture@1"']);
  assert.deepEqual(validateFixture({ schema: "dsh-mobile/reducer-fixture@1", steps: [{ kind: "bogus" }] }), [
    'step 0 has unsupported kind "bogus"',
  ]);
});

// ---------------------------------------------------------------------------
// Real session fixtures (provided by e2e-dev; read-only for this task)
// ---------------------------------------------------------------------------

if (realFiles.length === 0) {
  test("real session fixtures: skipped (tools/reducer-fixtures/real/ is empty)", { skip: true }, () => undefined);
} else {
  for (const file of realFiles) {
    const name = file.replace(/^.*[\\/]/, "");
    test("real session fixture replay: " + name, async () => {
      const fixture = await loadFixture(file);
      const report = verifyRealSession(fixture);
      const failed = report.assertions.filter((assertion) => !assertion.ok);
      assert.deepEqual(failed, [], "real fixture parity failed: " + JSON.stringify(failed));
      const { result } = await replayFixtureFile(file);
      assert.equal(result.state.resyncRequired, 0, "real fixture replay must not need resync");
      assert.equal(result.state.lastSeq !== null, true);
      // Injected model context must never surface as chat rows (§6.2.1 rule 6).
      const injectedKinds = new Set(["agent-instructions", "runtime-context", "skill-catalog", "time-context"]);
      for (const rawEvent of result.rawEvents) {
        if (rawEvent?.type !== "user/message") continue;
        const kind = rawEvent.data?.source?.kind;
        if (!injectedKinds.has(kind)) continue;
        assert.equal(
          result.state.items.some((item) => item.kind === "user" && item.seq === rawEvent.seq),
          false,
          "injected " + kind + " user/message seq " + rawEvent.seq + " must not render",
        );
      }
    });
  }

  const findByName = (basename) => realFiles.find((file) => file.replace(/^.*[\\/]/, "") === basename);

  const s29 = findByName("s29-tool-long-text.json");
  if (s29 !== undefined) {
    test("real s29 fixture: reasoning-only step creates no empty bubble; tool card is paired", async () => {
      const { result } = await replayFixtureFile(s29);
      const state = result.state;
      // Assert the STRUCTURE, not absolute seq numbers: re-capturing a fixture
      // shifts every seq (a later capture put the visible user turn at 8
      // instead of 10), and a hardcoded transcript made a real, correct replay
      // look like a product regression.
      // Structure only: the exact interleaving of assistant bubbles around a
      // tool call legitimately changes between captures, so assert invariants.
      const kinds = state.items.map((item) => item.kind);
      assert.equal(kinds.filter((kind) => kind === "user").length, 1, "one visible user turn");
      assert.equal(kinds.filter((kind) => kind === "tool").length, 1, "one tool card");
      assert.ok(kinds.includes("assistant"), "the reply is rendered");
      assert.doesNotThrow(() => summarizeState(state));
      const seqs = state.items.map((item) => item.seq);
      assert.deepEqual(seqs, [...seqs].sort((left, right) => left - right), "items ordered by seq");
      assert.equal(new Set(seqs).size, seqs.length, "no duplicated seqs");
      const tool = state.items.find((item) => item.kind === "tool");
      // The callId prefix is DSH-version specific ("call_" older, "call-" newer):
      // what matters is that the card carries a real, non-empty call id.
      assert.ok(tool.callId.length > 0, "tool card keeps its callId");
      // Settled, and settled to the truth the bridge reported: the failure was
      // specific to one capture (a later capture records isError:false). A tool
      // card must never stay "running" after its result arrived.
      const toolResult = result.rawEvents.find((event) => event.type === "tool/result");
      assert.ok(toolResult, "the fixture records a tool/result");
      assert.notEqual(tool.status, "running", "tool card is settled by its result");
      assert.equal(tool.status, extractToolResult(toolResult.data).isError ? "error" : "done");
      // The whole point of the fixture: a reasoning-only step must not leave an
      // empty assistant bubble, and every rendered tool has its call paired.
      assert.equal(state.items.some((item) => item.kind === "assistant" && item.text.trim() === ""), false);
      // rawEvents spans the snapshot records AND the live steps, so the same
      // durable event can appear twice; compare unique seqs instead.
      const uniqueToolCalls = new Set(
        result.rawEvents.filter((event) => event.type === "tool/call").map((event) => event.seq),
      );
      const toolCards = state.items.filter((item) => item.kind === "tool");
      assert.equal(toolCards.length, uniqueToolCalls.size, "every tool/call collapses into exactly one card");
      const callIds = toolCards.map((item) => item.callId);
      assert.equal(new Set(callIds).size, callIds.length, "no duplicate cards for one callId");
    });
  }

  const r1 = findByName("r1-reconnect-mid-stream.json");
  if (r1 !== undefined) {
    test("real r1 fixture: reconnect snapshot replaces the window without duplicating the final message", async () => {
      const { result } = await replayFixtureFile(r1);
      const state = result.state;
      // Same reasoning as s29: structure, not absolute seq numbers.
      assert.deepEqual(state.items.map((item) => item.kind), ["user", "assistant"]);
      assert.equal(state.items.filter((item) => item.kind === "assistant").length, 1, "the replayed snapshot must not duplicate the final message");
      assert.equal(state.streaming, undefined);
      assert.match(state.items.find((item) => item.kind === "assistant").text, /DONE/);
      assert.equal(state.resyncRequired, 0);
      const seqs = state.items.map((item) => item.seq);
      assert.equal(new Set(seqs).size, seqs.length, "no duplicated seqs");
    });
  }

  const r1Mid = findByName("r1-mid-attempt-reconnect.json");
  if (r1Mid !== undefined) {
    test("real r1-mid fixture: live-attempt baseline rebuild + dense continuation, no lost/duplicated text", async () => {
      const { result } = await replayFixtureFile(r1Mid);
      const state = result.state;
      assert.equal(state.resyncRequired, 0);
      assert.equal(state.streaming, undefined, "step/end retires the retained transient row");
      assert.deepEqual(state.items.map((item) => [item.kind, item.seq]), [
        ["user", 10],
        ["assistant", 22],
      ]);
      const assistant = state.items.find((item) => item.kind === "assistant");
      assert.match(assistant.text, /DONE/);
      assert.equal(assistant.truncated, undefined);
      // The reconnect snapshot must carry a live attempt baseline (nextIndex>0).
      const fixture = await loadFixture(r1Mid);
      const snapshots = fixture.steps.filter((step) => step.kind === "snapshot");
      const liveBaseline = snapshots
        .map((step) => step.snapshot?.assistantStream?.activeAttempt)
        .find((attempt) => attempt !== undefined && attempt !== null);
      assert.ok(liveBaseline, "expected a snapshot with assistantStream.activeAttempt");
      assert.ok(liveBaseline.nextIndex > 0, "expected a live baseline with buffered chunks");
      assert.ok(liveBaseline.startedAfterSeq > 0);
    });
  }

  const truncated = findByName("user-message-truncated.json");
  if (truncated !== undefined) {
    test("real truncated fixture: bridge-capped user message renders with truncated flag, never as complete", async () => {
      const { result } = await replayFixtureFile(truncated);
      const state = result.state;
      const userItems = state.items.filter((item) => item.kind === "user");
      assert.equal(userItems.length, 1);
      const row = userItems[0];
      assert.equal(row.seq, 10);
      assert.equal(row.truncated, true);
      assert.equal(row.text.endsWith("…[truncated]"), true);
      assert.ok(row.text.length > 128 * 1024, "expected the capped leaf (>128 KiB) with marker suffix");
      assert.equal(state.truncatedEvents, 2, "both truncated event frames are counted");
      assert.equal(state.resyncRequired, 0);
      assert.equal(state.unknownEvents, 0);
    });
  }
}

