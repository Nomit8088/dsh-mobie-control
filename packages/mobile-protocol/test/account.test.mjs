import test from "node:test";
import assert from "node:assert/strict";
import {
  ACCOUNT_ACTIONS, CAP_ACCOUNT_CONTEXT, BridgeError, ERROR_DEFINITIONS,
  isAccountId, parseAccountContext, parseAccountOwner, parseAccountOwnerInitializeArgs,
} from "../src/index.ts";

const accountId = "acc_AaBbCcDdEeFfGgHhIiJjKk";
const otherAccountId = "acc_0123456789abcdefghijkl";
const context = (patch = {}) => ({
  version: 1, accountId, displayName: "账号 A", ownerAccountId: accountId,
  hostId: "host-a", bindingId: "binding-a", deviceId: "device-a",
  role: "operator", scope: "instance", policyRevision: 1, authEpoch: 2,
  actions: [...ACCOUNT_ACTIONS], ...patch,
});
const invalid = fn => assert.throws(fn, error => error instanceof BridgeError && error.code === "account/context-invalid" && error.retryable === false);

 test("account capability and actions are a closed immutable contract", () => {
  assert.equal(CAP_ACCOUNT_CONTEXT, "account/context/v1");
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

test("context projection trims names and detaches the whitelist and actions", () => {
  const input = context({ displayName: "  账号 A  ", futureMetadata: { secret: true }, actions: [...ACCOUNT_ACTIONS].reverse() });
  const parsed = parseAccountContext(input, { hostId: "host-a", bindingId: "binding-a", deviceId: "device-a", accountId, authEpoch: 2 });
  assert.deepEqual(parsed, context({ actions: [...ACCOUNT_ACTIONS].reverse() }));
  assert.notEqual(parsed, input);
  assert.notEqual(parsed.actions, input.actions);
  input.actions.pop();
  input.displayName = "changed";
  assert.equal(parsed.actions.length, ACCOUNT_ACTIONS.length);
  assert.equal(parsed.displayName, "账号 A");
  parsed.actions.pop();
  assert.equal(ACCOUNT_ACTIONS.length, 10);
  assert.deepEqual(parseAccountContext(Object.assign(Object.create(null), context())), context());
});

test("context rejects missing, malformed and out-of-version authority fields", () => {
  for (const field of Object.keys(context())) {
    const missing = context();
    delete missing[field];
    invalid(() => parseAccountContext(missing));
  }
  for (const value of [null, undefined, [], "context", 1, new Date(), Object.create(context())]) invalid(() => parseAccountContext(value));
  for (const patch of [
    { version: 2 }, { version: "1" }, { accountId: "acc_short" }, { ownerAccountId: "acc_short" },
    { ownerAccountId: otherAccountId }, { role: "viewer" }, { scope: "workspace" },
    { actions: [] }, { actions: ACCOUNT_ACTIONS.slice(1) }, { actions: [...ACCOUNT_ACTIONS, "account/admin"] },
    { actions: [...ACCOUNT_ACTIONS.slice(1), ACCOUNT_ACTIONS[1]] },
    { actions: [...ACCOUNT_ACTIONS.slice(1), "account/admin"] }, { actions: "*" },
  ]) invalid(() => parseAccountContext(context(patch)));
  for (const field of ["policyRevision", "authEpoch"]) {
    for (const value of [0, -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, "1", null]) invalid(() => parseAccountContext(context({ [field]: value })));
    assert.equal(parseAccountContext(context({ [field]: Number.MAX_SAFE_INTEGER }))[field], Number.MAX_SAFE_INTEGER);
  }
});

test("context enforces identifier and display-name bounds without stripping controls", () => {
  for (const field of ["hostId", "bindingId", "deviceId"]) {
    for (const value of ["", "x".repeat(257), "a\nb", "a\u0000b", "a\u007fb", "a\u0085b", null, 3]) invalid(() => parseAccountContext(context({ [field]: value })));
    assert.equal(parseAccountContext(context({ [field]: "x".repeat(256) }))[field].length, 256);
  }
  for (const value of ["", "   ", "x".repeat(81), "\tname", "name\n", "a\u009fb", null, 3]) invalid(() => parseAccountContext(context({ displayName: value })));
  assert.equal(parseAccountContext(context({ displayName: `  ${"x".repeat(80)}  ` })).displayName.length, 80);
});

test("expected context fences every identity and epoch independently", () => {
  for (const [field, value] of Object.entries({ hostId: "host-b", bindingId: "binding-b", deviceId: "device-b", accountId: otherAccountId, authEpoch: 3 })) {
    invalid(() => parseAccountContext(context(), { [field]: value }));
  }
  invalid(() => parseAccountContext(context(), { authEpoch: undefined }));
  invalid(() => parseAccountContext(context(), { future: true }));
  invalid(() => parseAccountContext(context(), null));
  assert.deepEqual(parseAccountContext(context(), {}), context());
});

test("all account parsers reject prototype keys, inherited fields and accessors", () => {
  const args = { hostId: "host-a", displayName: "账号 A", confirm: true };
  const owner = { accountId, displayName: "账号 A", policyRevision: 1, initializedAt: 0 };
  for (const [parse, valid] of [[parseAccountContext, context()], [parseAccountOwnerInitializeArgs, args], [parseAccountOwner, owner]]) {
    for (const key of ["__proto__", "constructor", "prototype"]) {
      const value = JSON.parse(JSON.stringify(valid));
      Object.defineProperty(value, key, { value: {}, enumerable: true });
      invalid(() => parse(value));
    }
    invalid(() => parse(Object.create(valid)));
    const accessor = { ...valid };
    Object.defineProperty(accessor, "displayName", { get() { throw new Error("getter must not run"); } });
    invalid(() => parse(accessor));
  }
});

test("owner initialization only accepts confirmed local-admin fields and returns a fresh value", () => {
  const args = { hostId: "host-a", displayName: "  账号 A  ", confirm: true };
  assert.deepEqual(parseAccountOwnerInitializeArgs(args), { ...args, displayName: "账号 A" });
  assert.deepEqual(parseAccountOwnerInitializeArgs({ ...args, accountId }), { ...args, displayName: "账号 A", accountId });
  assert.notEqual(parseAccountOwnerInitializeArgs(args), args);
  for (const value of [null, [], {}, { ...args, confirm: false }, { ...args, confirm: 1 }, { ...args, hostId: "" }, { ...args, hostId: "x".repeat(257) }, { ...args, accountId: undefined }, { ...args, accountId: "acc_short" }, { ...args, displayName: "\nname" }, { ...args, displayName: "x".repeat(81) }, { ...args, role: "operator" }, { ...args, actions: ACCOUNT_ACTIONS }, { ...args, ownerAccountId: accountId }]) invalid(() => parseAccountOwnerInitializeArgs(value));
});

test("owner records reuse account/name/revision validation and require a nonnegative safe timestamp", () => {
  const owner = { accountId, displayName: "账号 A", policyRevision: 1, initializedAt: 0 };
  assert.deepEqual(parseAccountOwner(owner), owner);
  assert.notEqual(parseAccountOwner(owner), owner);
  assert.equal(parseAccountOwner({ ...owner, displayName: "  账号 A  ", initializedAt: Number.MAX_SAFE_INTEGER }).initializedAt, Number.MAX_SAFE_INTEGER);
  for (const field of Object.keys(owner)) {
    const missing = { ...owner };
    delete missing[field];
    invalid(() => parseAccountOwner(missing));
  }
  for (const patch of [{ accountId: "bad" }, { displayName: "   " }, { displayName: "\tname" }, { policyRevision: 0 }, { policyRevision: Number.MAX_SAFE_INTEGER + 1 }, { initializedAt: -1 }, { initializedAt: 0.5 }, { initializedAt: Infinity }, { initializedAt: Number.MAX_SAFE_INTEGER + 1 }, { initializedAt: "0" }, { initialAt: 0 }, { future: true }]) invalid(() => parseAccountOwner({ ...owner, ...patch }));
});
