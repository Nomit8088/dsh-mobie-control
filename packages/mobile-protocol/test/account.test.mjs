import test from "node:test";
import assert from "node:assert/strict";
import { ACCOUNT_ACTIONS, BridgeError, ERROR_DEFINITIONS, isAccountId } from "../src/index.ts";

const accountId = "acc_AaBbCcDdEeFfGgHhIiJjKk";
const otherAccountId = "acc_0123456789abcdefghijkl";

test("account actions are a closed immutable contract", () => {
  assert.deepEqual(ACCOUNT_ACTIONS, [
    "workspace/read", "workspace/write", "session/read", "session/write", "session/execute",
    "interaction/respond", "notification/read", "file/read", "file/write", "device/use",
  ]);
  assert.ok(Object.isFrozen(ACCOUNT_ACTIONS));
  for (const code of ["not-initialized", "already-initialized", "context-invalid", "mismatch", "capability-required", "policy-changed", "schema-upgrade-required"]) {
    const definition = ERROR_DEFINITIONS[`account/${code}`];
    assert.equal(definition.retryable, false);
    assert.ok(definition.message.length > 0);
    assert.deepEqual(new BridgeError(`account/${code}`).toWire(), { code: `account/${code}`, ...definition });
  }
});

test("account identifiers enforce the exact acc_ plus 22 base64url shape", () => {
  for (const value of [accountId, otherAccountId, `acc_${"_".repeat(22)}`, `acc_${"-".repeat(22)}`]) assert.equal(isAccountId(value), true);
  for (const value of [null, undefined, 1, {}, "", "acc_", `acc_${"a".repeat(21)}`, `acc_${"a".repeat(23)}`, `acc_${"a".repeat(21)}=`, `acc_${"a".repeat(21)}/`, `ACC_${"a".repeat(22)}`, `${accountId}\n`]) assert.equal(isAccountId(value), false);
});
