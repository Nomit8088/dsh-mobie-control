# Device control SDK prototype evidence

Validated against the local DSH 0.2.1-rc.2 installation on 2026-10-27. This package deliberately uses structural SDK interfaces, without importing DSH packages into production bridge code.

## Verified Host contracts

- `dsh-tools/lib/types/index.d.ts:216–242,305–322`: the real tool execution supplies `agent`, `callId` and an invocation `signal`. There is no SDK `runId` or `originInputId` property. `device-task-owners.ts` obtains the origin from the admitted human message's stable `id`; a random owner ID and monotone owner epoch are separate from the Agent/session identity.
- `dsh-agent/lib/types/runtime-types.d.ts:186–209,263–310,387–391`: inbox insertion, admitted pre-step messages, turn-stopping, `steer` and `inject` exist. New `source.kind=user` input invalidates the old owner synchronously. Internal continuation messages have their own producer source and private message-ID association; they are filtered again at pre-step and never become new human authorization.
- `dsh-agent-loop/lib/index.js:800–813,902–927,1000–1006`: `steer` retains the identified message when adding it to next-step input and wakes an idle Agent. Pre-step is a waterfall, and turn-stopping is serial. The bridge calls `next()` and respects rejection; it does not keep a model running merely to maintain a phone wait.
- `dsh-tools/lib/types/index.d.ts:632–645`: registration on `agent.ctx.get('tools')` is scoped. Missing or global-only accessors fail closed before opening a phone task. Full tools are disposed when their owner ends; no global registration toggling affects other agents.
- `dsh-tool-fs/lib/index.js:909–916,966–973,1027–1031`: actual request-header provider/model overrides Agent defaults; the exact route must explicitly advertise `inputModalities: ['image', ...]`. `attachments.saveImage({data, mediaType, name})` creates an attachment; `output.render` emits `{type:'image',attachment:ref}`. The bridge follows these contracts and composes normalization geometry before allowing coordinate actions.

## Executed behavioral prototype

`test/device-sdk-prototype.test.mjs` loads the actual installed Cordis, ToolRuntime, scope and message constructors. It executes registered bridge tools through the real ToolRuntime; validates exact `exec.agent` identity, scoped visibility and Host pre-execute denial; dispatches the actual event waterfalls; checks that pending logical ownership survives turn-stopping, and that new human input removes scoped tools. The phone endpoint and Agent steering sink in this test are controlled test doubles. It is not a real-device or end-to-end AgentLoop/model test.

The test uses `DSH_SDK_ROOT` when supplied and defaults to the verified local installation. It skips explicitly when no installation exists; production execution still enforces the structural runtime gates.

`test/device-control.test.mjs` covers source/Agent isolation, bounded waits, once-only continuation consumption, approval/new-goal races, stale events, independent operations/requests/unconsumed notices, explicit device selection, ambiguous-device rejection, terminal ledger projection, model image gating, SHA-256 and chunk identity, release-time cancellation, and final attachment-to-phone coordinate conversion.

`test/device-negotiation.test.mjs` performs signed real mobile/v1 handshakes to verify challenge advertising, mutual v2 consent and legacy compatibility.

## Runtime boundaries

No per-write v2 approval listener is installed. Existing Host policy still runs before the tool body and can deny or ask. The legacy writer always refuses without trusted source/task context; all legacy requests to v2 connections are refused. Reconnection never rebinds a prior task: discovery accepts an old task/operation reference only for a content-free terminal ledger query.

Phone permissions remain authoritative. The bridge cannot reclaim attachments already committed to Host history or bytes already delivered to a model. Android and real-device execution must be validated by the mobile/native integration suite and device acceptance work.
