import assert from "node:assert/strict";
import test from "node:test";
import { mobileConnectSnapshot } from "../src/diagnostics/mobile-connect.ts";

test("the diagnostic export keeps only the latest mobile/v3 dial outcome and duration", () => {
  assert.deepEqual(mobileConnectSnapshot([]), {});
  const timeline = [
    { path: "mobile/v3 connect", at: 1, durationMs: 1200, connection: {
      path: "mobile/v3 connect", durationMs: 1200, outcome: "failed", stages: { syncTime: 40, binding: 80, ws: 1000 }, code: "ERR_TRANSPORT",
    } },
    { path: "mobile/v3 foreground probe", at: 2, durationMs: 30, connection: { path: "mobile/v3 foreground probe", durationMs: 30, outcome: "timeout" } },
    { path: "mobile/v3 connect", at: 3, durationMs: 210, connection: {
      path: "mobile/v3 connect", durationMs: 210.4, outcome: "connected", stages: { syncTime: 10, handshake: 200 },
    } },
  ];
  assert.deepEqual(mobileConnectSnapshot(timeline), { transport: "tailnet", phase: "ready", connectDurationMs: 210 });
  assert.deepEqual(mobileConnectSnapshot([timeline[0]]), { transport: "tailnet", phase: "failed", connectDurationMs: 1200 });
});
