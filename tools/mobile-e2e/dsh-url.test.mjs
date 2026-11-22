import test from "node:test";
import assert from "node:assert/strict";
import { extractDshWebUrl } from "./lib/dsh.mjs";

test("bridge admin URL printed before async DSH startup is never the web endpoint", () => {
  const admin = "[mobile-bridge] mobile-bridge admin (loopback only): http://127.0.0.1:3789/?token=admin-fixture\r\n";
  assert.equal(extractDshWebUrl(admin, 3998), undefined);
  const output = admin + "[mobile-bridge] mobile-bridge bindings in the DSH Web UI: http://127.0.0.1:3998/mobile-bridge/bindings\r\n" + "dsh web: http://127.0.0.1:3998/?token=launch-fixture\r\n";
  assert.equal(extractDshWebUrl(output, 3998), "http://127.0.0.1:3998/?token=launch-fixture");
});

test("web URL extraction waits for a complete startup line and preserves the complete token", () => {
  const chunk = "dsh web: http://127.0.0.1:3998/?token=part";
  assert.equal(extractDshWebUrl(chunk, 3998), undefined);
  assert.equal(extractDshWebUrl(chunk + "-two\n", 3998), "http://127.0.0.1:3998/?token=part-two");
});

test("startup diagnostics, missing launch tokens and mismatched web ports are refused", () => {
  assert.equal(extractDshWebUrl("dsh web: opening the default browser; pass --no-open to disable\n", 3998), undefined);
  assert.equal(extractDshWebUrl("dsh web: http://127.0.0.1:3998/\n", 3998), undefined);
  assert.equal(extractDshWebUrl("dsh web: http://127.0.0.1:3789/?token=wrong-port\n", 3998), undefined);
});

test("ANSI color and LF output do not hide the official startup URL", () => {
  assert.equal(extractDshWebUrl("\u001b[32mdsh web: https://localhost:3998/?token=fixture\u001b[0m\n", 3998), "https://localhost:3998/?token=fixture");
});
