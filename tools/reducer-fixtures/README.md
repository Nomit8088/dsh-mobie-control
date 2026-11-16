# Chat reducer fixtures (S29)

Replay fixtures for `apps/mobile/src/chat` (feature S29, docs/shared/protocol.md
§6.2/§6.2.1/§6.4). The fixture schema records business values without a transport handshake; existing real captures came from historical `mobile/v1`. A fixture is an ordered list of:
session snapshots, durable `event` frames, assistant `frame`s and history pages.
The same file format is used by:

- `samples/` — deterministic synthetic fixtures committed by this task
  (regenerate with `node tools/reducer-fixtures/generate-samples.mjs`);
- `real/` — real captured DSH sessions, **owned by e2e-dev** (this task only
  reads them; see “Real fixtures” below).

## Fixture schema `dsh-mobile/reducer-fixture@1`

```jsonc
{
  "schema": "dsh-mobile/reducer-fixture@1",
  "scenario": "r1-reconnect-mid-stream",           // free-form label
  "sessionId": "s_xxx",                            // default session id
  "capturedAt": "2026-10-19T00:00:00.000Z",        // optional
  "source": { "kind": "bridge-probe", "notes": "..." }, // optional provenance
  "steps": [
    { "kind": "snapshot",  "sessionId": "s_xxx", "snapshot": { /* SessionSnapshot */ } },
    { "kind": "event",     "event": { /* RawSessionEvent */ },
      "truncated": true, "originalBytes": 1048577 },     // optional frame-level flags
    { "kind": "assistant", "frame": { /* AssistantInnerFrame */ } },
    { "kind": "history",   "page": { /* SessionPage */ } }
  ],
  "expect": {                                       // optional assertions
    "assistantMessages": 2,                         // raw durable assistant/message count
    "assistantItems": 2,                            // reducer assistant items
    "assistantFrames": 5,                           // assistant steps applied
    "toolCalls": { "calls": 2, "results": 2, "paired": 2 },
    "unknownEvents": 0,
    "truncatedEvents": 0,
    "resyncRequired": 0,
    "duplicateSeqs": [],
    "finalItems": [ { "kind": "user", "seq": 2 }, { "kind": "assistant", "seq": 11 } ]
  }
}
```

Rules for recording real fixtures:

- Keep raw wire values: `event.type/seq/time/data/surfaceOp/sourceEventSeqs`,
  `frame.type/attemptId/revision/index/outcome`, snapshot `cursor/records/
  hasMore/projections/assistantStream` unchanged. Do not renumber seqs, do not
  reorder steps.
- Long string leaves may be truncated; structural fields that drive display
  (`type`, `seq`, `surfaceOp`, `sourceEventSeqs`, `data.turn`, `data.step`,
  `data.callId`, `data.message.toolCallId`, `data.interrupted`) must be kept.
  Set `"truncated": true` on the `event` step when the bridge did.
- Assistant frames must stay dense: `revision` increments by exactly 1 from the
  snapshot `assistantStream.revision` baseline, chunk `index` is `0..n-1`,
  `end.index` equals the number of chunks sent.
- A reconnect recording should include the **second** subscribe snapshot (with
  `assistantStream` baseline) before the post-reconnect frames, so the reducer's
  baseline rebuild path is exercised.

## Commands

```powershell
# replay one or more fixtures with parity checks (exit 1 on failure)
node tools/reducer-fixtures/verify.mjs tools/reducer-fixtures/samples tools/reducer-fixtures/real

# deep real-capture analysis (stream continuity, chunk vocabulary, streamed vs
# durable text, settlement/end order, tool pairing, truncation, compaction)
node tools/reducer-fixtures/report-real.mjs tools/reducer-fixtures/real

# convert recorded bridge frames (JSON array or JSONL) to a fixture
node tools/reducer-fixtures/capture.mjs --frames recorded.jsonl `
  --scenario my-scenario --session s_xxx --out tools/reducer-fixtures/real/my.json

# validate fixture structure only
node tools/reducer-fixtures/capture.mjs --check tools/reducer-fixtures/samples/r1-reconnect-mid-stream.json

# regenerate synthetic samples
node tools/reducer-fixtures/generate-samples.mjs

# app tests (includes samples + real/ when present)
node --test apps/mobile/test/chat.*.test.mjs
```

`capture.mjs` never starts or connects to DSH; the Lead/e2e-dev supplies the
real captured frames.

## `verifyRealSession()` parity checks

`tools/reducer-fixtures/verify.mjs` exports `verifyRealSession(input)`; it
accepts a fixture object, a `SessionRecord[]` window, or
`{sessionId, cursor, hasMore, records, events, assistantFrames}` and returns
`{ok, applied, durable, parity, state, assertions}`. Assertions:

- chat item seqs are strictly ascending and unique;
- snapshot windows are ascending/unique and live events are gap-free from
  `cursor+1`;
- assistant parity: `durable assistant/message events that are not shadowed by
  a surfaceOp.replace and carry non-empty visible text == reducer assistant
  items`. Compaction legitimately removes rows; reasoning-only/tool-call-only
  assistant messages intentionally produce no bubble under the P2 chat contract
  (their tool card comes from `tool/call`), so raw counts can exceed item counts;
- tool pairing: every `tool/call` callId has a `tool/result` and updates the
  card (pairing rate 1.0);
- reducer watermark (`lastSeq`) exists and no fixture replay required resync
  (for fixtures).

Note: injected model context (`user/message` sources `agent-instructions`,
`runtime-context`, `skill-catalog`, `time-context`, …) is intentionally not
rendered by the reducer (protocol §6.2.1 rule 6), so `items.user` can be much
smaller than the raw `user/message` count in a real session.

## Real fixtures

`real/*.json` is produced by e2e-dev from real DSH sessions (Lead runs them;
this task must not start DSH). The reducer test suite automatically replays
every file in `real/` and fails on parity violations. Until the directory has
fixtures the corresponding tests are reported as skipped. e2e may add new
capture files; existing files are not rewritten. Hash convention: SHA-256 and
bytes of the **complete JSON file including its trailing newline**
(`Get-FileHash`-compatible).

Current captures (2026-10-18/19, S29 P2):

| Fixture | Bytes / SHA-256 | Covers | Known gaps |
|---|---|---|---|
| `real/s29-tool-long-text.json` | 4,260,581 / `894b5a3024994c4d84b655b1ef768c766a18c1ff11dd538a0a51cec354cca191` | 2 steps / 1120 assistant frames; real chunk vocabulary (`text-delta`, `reasoning-delta`, `tool-call-delta`, `block-start/end`, `usage`, `finish`); streamed text == durable text (490 chars, exactly once); durable-before-`end` settlement order (×2); `tool/call`↔`tool/result` pairing with `isError`; reasoning-only assistant step (no empty bubble) | no compaction; no truncation flags (biggest event is a 610 KB `request/header` whose leaves stay under the bridge caps); no baseline `activeAttempt` |
| `real/r1-reconnect-mid-stream.json` | 3,711,218 / `13c3e053e74dd401d9752af49dadb1700867be236369b2e2d1ff836de14e8f62` | reconnect second snapshot with `assistantStream.revision=124` replaces the whole window; final `assistant/message` appears once; seq windows contiguous | second snapshot has `activeAttempt: null` (attempt already settled by reconnect) — live-attempt baseline rebuild is covered by `r1-mid-attempt-reconnect` instead |
| `real/r1-mid-attempt-reconnect.json` | 3,960,296 / `411e9a85e82cc8225c873295e61f916658dfbf4b9d8fe0916db790d3bacef1b0` | **live-attempt baseline rebuild**: second snapshot has `assistantStream.revision=2` with `activeAttempt{nextIndex:1,stream:[1 record]}`; 653 post-reconnect assistant frames continue dense from revision 3 / chunk index 1 with zero revision/index problems; streamed (baseline + live) text == durable text (1096 chars, exactly once); durable-before-`end`; final message appears once | none for the reducer path |
| `real/user-message-truncated.json` | 1,970,369 / `a7e2e563e6552200b43b30212075749c5eec40a531761be0b6d9fb64d4c0eeaf` | **bridge long-leaf truncation**: 18 event steps with frame-level `truncated:true` on two frames (`agent/inbox/spliced` seq 3 and `user/message` seq 10); capped leaf is exactly 131,084 chars (128 KiB + `…[truncated]`); user row is visible with `truncated:true` and never shown as complete; `truncatedEvents=2`, resync=0; assistant/attempt settlement produces no row; `turn/end` aborted notice | no assistant/message (attempt-only settlement); no compaction |

Known real-capture boundaries (as established with e2e):

- **tool/result truncation is unreachable under the standard preset**: bridge caps
  a single string leaf >128 KiB, while standard tool outputs are capped lower
  (pwsh 64 KB, fs read 50 KB, persistent pwsh 16 KB, web fetch similar). Only
  `dsh-tool-terminal` (minimal preset, Windows PTY) can exceed it; producing
  such a capture would require an e2e-only patch. The reducer's tool-result
  truncation path is covered by synthetic `samples/tools-unknown-truncated.json`.
- **Historical captures did not trigger compaction through the then-current mobile/v1 whitelist** (no
  `compact` method); a real compaction capture must come from a desktop/DSH
  native session. Synthetic `samples/compaction-replace.json` covers the reducer
  path and is the recorded evidence for these captures. Current clients may expose host commands through optional `command/execute`; that does not turn the existing recordings into new mobile/v2 or device acceptance.
- hash convention: bytes/SHA-256 of the complete JSON file including the
  trailing newline (`Get-FileHash`-compatible). Existing capture files are not
  rewritten; new scenarios use new file names.

`report-real.mjs` prints per-fixture assistant-stream continuity (revision /
dense chunk index / `end.index`), chunk-type histogram, settlement-vs-`end`
order, streamed-vs-durable text occurrences, tool pairing, truncation markers
and compaction consistency; use it when new captures land.

## Verified event-shape assumptions

Field shapes were verified against the shipped DSH 0.2.1-rc.2 packages
(docs/shared/implementation-facts.md §C1/§C2) and are parsed defensively:

| Event | data shape used |
|---|---|
| `user/message` | `{role:'user', id, content: ContentBlock[], source}`; text from `text` blocks. Compaction checkpoint = `source.kind === 'compact-checkpoint'` |
| `assistant/message` | `{turn, step, message:{content}, stream, interrupted?}`; text from `message.content`, fallback to `stream` text runs |
| `tool/call` | `{turn, step, callId, name, arguments}` (`arguments` is a raw JSON string) |
| `tool/result` | `{turn, step, message:{role:'tool', toolCallId, isError?, content}, error?}`; paired by callId |
| `turn/start|end` | `{turn}` / `{turn, reason:{kind,...}}`; failure notice for non-completed kinds |
| `step/start|end` | `{turn, step}`; retirement of the retained assistant row |
| `compaction/*` | `compaction/summary.shadowedSeqs` + replacement `user/message` with `surfaceOp:{op:'replace',startSeq,endSeq}` and `sourceEventSeqs` |
| assistant frames | `start{attemptId,revision,startedAfterSeq,turn,step}`, `chunk{attemptId,revision,index,time,chunk}`, `end{attemptId,revision,index,outcome}`; `chunk.chunk` is a raw LLM `StreamChunk` (`text-delta`/`reasoning-delta`/`tool-call-delta`/...); snapshot `activeAttempt.stream` is a compact `AssistantStreamRecord[]` |
| settlement association | durable event must be `assistant/message` (`surfaceOp === 'append'`) or `assistant/attempt`, `seq > startedAfterSeq`, `data.turn/step` equal to the attempt |
