# Protocol client ↔ real bridge e2e guide (P2)

Owner: protocol-dev. Audience: e2e-dev / Lead.
Client modules: `apps/mobile/src/protocol/*` (pure TS) + `apps/mobile/src/transport/node.ts` (Node e2e only).
This guide is a **minimal smoke script shape**, not a framework; `tools/mobile-e2e` owns the matrix.

## 1. Prerequisites from the running bridge

From the bridge loopback admin API (`http://127.0.0.1:<adminPort>/admin`):

- `GET /admin/info` → `{ host:{hostId,name,platform,dshVersion,bridgeVersion}, hostPubKey, tlsFp, wsUrl, caps, ... }`
- `GET|POST /admin/pair/new` → `{ code, expiresAt, pairingUri, qr }`
- `POST /admin/revoke {bindingId|deviceId, closeConnections?}` for R6
- `GET /admin/bindings`, `GET /admin/debug` for assertions.

`pairingUri` is `dshmobile://pair/v1?...`; the client parses and claims it over
pinned HTTPS (`wss → https`, `/mobile/v1 → /mobile/v1/pair/claim`).

## 2. Minimal smoke script (Node 24, type stripping)

```js
import { createNodeTransport, createNodeCrypto } from "../../apps/mobile/src/transport/node.ts";
import { pairWithQr } from "../../apps/mobile/src/protocol/pairing.ts";
import { createConnection } from "../../apps/mobile/src/protocol/connection.ts";
import { createAppClient } from "../../apps/mobile/src/protocol/app-client.ts";

const ADMIN = "http://127.0.0.1:3781";
const info = await (await fetch(ADMIN + "/admin/info")).json();
const issued = await (await fetch(ADMIN + "/admin/pair/new", { method: "POST" })).json();

const transport = createNodeTransport();
const crypto = createNodeCrypto(); // keep this instance for reconnect/host-restart tests

// 1) pairing over pinned TLS -> verified HostBinding
const outcome = await pairWithQr({
  uri: issued.pairingUri,
  transport,
  crypto,
  platform: "node-e2e",
  appVersion: "0.0.1",
});
const binding = outcome.host;
if (binding.hostId !== info.host.hostId || binding.tlsFp !== info.tlsFp) throw new Error("binding mismatch");

// 2) wire-level connection (snapshot/cursor/assistant assertions)
const frames = [];
const conn = createConnection({
  transport,
  crypto,
  binding,
  platform: "node-e2e",
  appVersion: "0.0.1",
  callbacks: { onFrame: (frame) => frames.push(frame) }, // callbacks are all optional
});
const hello = await conn.connect();
const { subId, snapshot } = await conn.subscribe(sessionId, { assistantStream: true });
// snapshot.cursor / records / hasMore / projections / assistantStream are passthrough.

// 3) AppClient facade (reconnect/recovery/matrix scenarios)
const client = createAppClient({
  transport,
  crypto,
  store: { get: async () => null, set: async () => {}, delete: async () => {}, keys: async () => [] },
  events: { /* all ClientEvents callbacks; AppClient routes every push frame */ },
  appVersion: "0.0.1",
  platform: "node-e2e",
  backoff: { minMs: 10, maxMs: 100 }, // fast reconnect for e2e
});
await client.connectHost(binding);
await client.openSession(sessionId);
// drop: conn is internal; for R1/R3 use client.disconnect({stopReconnect:false}) (closes and lets auto-reconnect run)
//       or ProtocolConnection.close()/bridge-side kill; R6: await onBindingRevoked / phase.kind === "revoked".
```

## 3. Scenario mapping (what to assert)

| Scenario | Drive | Expected observable |
|---|---|---|
| basic | pair → `createConnection` → hello_ok → `session/list` → `session/send` → `session/subscribe` | hello generation/hostBootId, `res.ok`, event seq continuous from `snapshot.cursor+1` |
| R1 drop/reconnect | `client.disconnect({stopReconnect:false})` (or kill server socket) | phases `reconnecting → handshaking → ready`; recovery req order `pending/list → session/subscribe → session/list`; `onResyncRequired(sessionId,"reconnected")`; `openSession()` returns buffered fresh snapshot |
| R2 send idempotency | send same `requestId` twice; or drop during send | bridge dedupe (`duplicate:true` or accepted once); client outbox retries with the **same** requestId only when `hostBootId` unchanged |
| R3 assistant | real prompt while subscribed | assistant revision strictly +1, chunk dense index, `end.index == chunks sent`; no `onAssistantRebaseline` for valid streams |
| R5 bridge/DSH restart | restart bridge process, keep same `NodeDeviceCrypto` | reconnect works (same device identity); if `hostBootId` changed, queued sends reject `session/send-interrupted` (no duplicate risk) |
| R6 revoke | `POST /admin/revoke {bindingId}` | `onBindingRevoked` + `onPhase({kind:"revoked"})`; no reconnect attempts afterwards; close code 4001 source "server" |
| R7 two hosts | pair host A + host B, `client.switchHost(bindingB)` | old socket closed, transient session/pending state cleared, `activeSessionId == null` |

## 4. Useful exports

- `createAppClient(options): AppClient`; `AppClientImpl` adds `sessions`, `pendingRevision`,
  `renameSession`, `searchSessions`, `hostInfo`, `rpc`.
- `createConnection(options): ProtocolConnection` — `onFrame` raw frame tap, `closeInfo`,
  `subIdForSession`, `cursorForSession`.
- `pairWithQr({uri,transport,crypto,platform,appVersion})`, `pairOverTransport({pairingUri,...})`,
  `manualPairingTarget(...)`, `createPairingApi(deps?)`.
- `createNodeTransport(): PinnedTransport` (wss only; 127.0.0.1 self-signed OK; pin mismatch → close 4013, no retry),
  `createNodeCrypto({identity?})`, `NodeDeviceCrypto.exportIdentity()` to reuse the device key across restarts.
- Error model: `ClientProtocolError{code,retryable,wire?,close?}`, `PairingError{code,retryable,httpStatus?,wire?}`.

## 5. Unit-test evidence (what is already covered without a live bridge)

```powershell
node --test apps/mobile/test/protocol.pairing.test.mjs apps/mobile/test/protocol.connection.test.mjs `
  apps/mobile/test/protocol.app-client.test.mjs apps/mobile/test/protocol.close-codes.test.mjs `
  apps/mobile/test/protocol.node-transport.test.mjs
# 53 tests, 53 pass (fake bridge with real Ed25519 + a real self-signed TLS listener for pin/WSS tests)
```
