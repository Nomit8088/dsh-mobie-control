# Chat reducer (S29)

Implementation of `apps/mobile/src/contracts/chat.ts` for docs/shared/protocol.md
§6.2/§6.2.1/§6.3/§6.4 and docs/shared/implementation-facts.md §C1/§C2.

```ts
import { createChatReducer } from "./chat/index.ts";
const reducer = createChatReducer(sessionId);          // Lead integration factory
reducer.subscribe((state) => render(state));           // immutable snapshots
reducer.applySnapshot(snapshot, sessionId);            // subscribe opening value
reducer.applyEvent(event);                             // durable event frame
reducer.applyAssistant(frame);                         // assistant transient frame
reducer.prependHistory(page);                          // session/history page
reducer.markResyncRequired("reason");                  // client-side gap/sub_end
```

## Display rules

- `state.items` is ordered by `seq` ascending and represents the **current
  surface**: a `surfaceOp:{op:'replace'}` event removes the replaced range
  (`sourceEventSeqs` ∪ numeric `startSeq..endSeq`) and then inserts its own row.
  Compacted assistant/user messages therefore disappear; the replacement
  compaction checkpoint becomes a `notice` row containing the clean
  `compaction/summary` text.
- `kind:'user'` rows are **human utterances only**: durable `user/message`
  events whose `source.kind` is `'user'` (prompt/steer) or
  `'user-question-reply'` (question `continued` answer). Injected model context
  (`agent-instructions`, `runtime-context`, `skill-catalog`, `time-context`,
  `session-reference`, `cron`, goal continuation, …) is handled for surfacing
  (seq/surface replacement) but **never rendered as a chat row** — protocol
  §6.2.1 rule 6 forbids presenting model context as chat messages. Replacement
  `user/message` nodes are always inserted after their shadowed range is
  removed (protocol §6.2.1 rule 3).
- `kind:'assistant'` rows carry the `text` blocks of the durable message. A
  reasoning-only / tool-call-only `assistant/message` has no displayable text
  under the P2 contract, so it produces **no empty bubble** (its tool card comes
  from `tool/call`); the raw durable assistant/message count may therefore
  exceed the number of assistant rows (parity is defined on visible rows).
  Reasoning/attachment/tool blocks are not rendered by the P2 contract.
- `kind:'tool'` rows are keyed by `callId`: `tool/call` creates `running`,
  `tool/result` updates the same card to `done`/`error` and fills `resultText`.
  A result without a loaded call (page boundary) becomes a completed placeholder.
- `kind:'notice'` rows are informational: compaction checkpoints and failed
  `turn/end` reasons (`severity:'warn'`). A checkpoint keeps its clean
  `compaction/summary` Markdown and is rendered in a bordered notice card with
  headings, lists and inline code; other notices stay plain text. Completed
  turns add no row.
- `kind:'unknown'` placeholders preserve unknown/newer durable event types
  (`eventType`, `seq`) without breaking seq continuity. Known log-only DSH
  events (`request/header`, `compaction/*`, `assistant/attempt`, …) render
  nothing.
- `item.truncated === true` means the bridge capped long content
  (`EventFrame.truncated` or the `…[truncated]` suffix). Never present such rows
  as complete content (protocol §6.2.1 rule 5).
- **Streaming row**: `state.streaming` is the transient assistant attempt.
  Render it only while `isStreamingVisible(state)` is true; use
  `streamingDisplayText(state)` / `streamingDisplayReasoning(state)`. A
  successfully committed row keeps `retainedUntilStepEnd: true` until the
  owning `step/end` arrives; it is already replaced by the durable
  `assistant/message` row, so the UI must not render it again (avoids duplicate
  bubbles). `pendingSettlement` means `end` committed and the durable event is
  still in flight.
- `resyncRequired` increments whenever the reducer cannot continue (seq gap,
  assistant revision/index violation, settlement mismatch, …). The client must
  re-subscribe and apply the new snapshot; the counter and `lastError` are reset
  by `applySnapshot`. `CHAT_RESYNC_REASONS` lists the stable reason strings.
- `truncatedEvents` / `unknownEvents` are counters for diagnostics; they reset on
  `applySnapshot` and are rebuilt from snapshot records.

## Truncation metadata

`EventFrame.truncated`/`originalBytes` are frame-level fields (protocol §6.2).
The contract types `applyEvent(event)`, so the implementation accepts an
optional second argument:

```ts
interface ChatEventMeta { truncated?: boolean; originalBytes?: number }
reducer.applyEvent(frame.event, { truncated: frame.truncated, originalBytes: frame.originalBytes });
```

Clients that only forward `RawSessionEvent` can instead put
`truncated`/`__truncated`/`originalBytes` on the event object; the bridge's
long-leaf `…[truncated]` suffix is also detected. The current store integration
(`apps/mobile/src/store/store.ts` `onEvent`) calls `applyEvent(frame.event)`
without the meta argument — passing the frame flags through is recommended
(tracked as an integration note for the Lead).

## Not implemented (explicitly out of P2 scope)

- Full event content retrieval for truncated leaves (`session/eventFull` is
  P2+, protocol §6.2.1 rule 5): rows stay flagged.
- Attachments/images rendering (content blocks are parsed but only `text` is
  rendered).
- Pending approval/question cards: they live in the pending center (protocol §7),
  not in the chat rows; question answers appear as ordinary user messages.
