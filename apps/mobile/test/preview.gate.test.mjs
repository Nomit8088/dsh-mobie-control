/**
 * Deliverable workspace gate (protocol §5.11 / threat-model plan §4).
 *
 * `FileStatValue.inWorkspace` is OPTIONAL: the bridge omits it whenever it
 * cannot compute the containment answer. Treating that as "inside" silently
 * downloaded files the host could not vouch for, so the gate is fail-closed.
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  needsWorkspaceConfirmation,
  workspaceConfirmationHint,
  workspaceConfirmationTitle,
  workspaceRiskOf,
} from "../src/preview/gate.ts";

test("workspace gate is fail-closed: only an explicit true skips confirmation", () => {
  assert.equal(needsWorkspaceConfirmation({}), true);
  assert.equal(needsWorkspaceConfirmation({ inWorkspace: undefined }), true);
  assert.equal(needsWorkspaceConfirmation({ inWorkspace: false }), true);
  assert.equal(needsWorkspaceConfirmation({ inWorkspace: true }), false);
});

test("risk reason distinguishes proven-outside from unprovable", () => {
  assert.equal(workspaceRiskOf({ inWorkspace: false }), "outside");
  assert.equal(workspaceRiskOf({}), "unknown");
  assert.equal(workspaceRiskOf({ inWorkspace: undefined }), "unknown");
});

test("confirmation copy separates the two risks", () => {
  assert.notEqual(workspaceConfirmationTitle("outside"), workspaceConfirmationTitle("unknown"));
  assert.match(workspaceConfirmationTitle("outside"), /工作区之外/);
  assert.match(workspaceConfirmationTitle("unknown"), /无法确认/);
  assert.match(workspaceConfirmationHint("outside"), /工作区之外/);
  assert.match(workspaceConfirmationHint("unknown"), /无法确认/);
});
