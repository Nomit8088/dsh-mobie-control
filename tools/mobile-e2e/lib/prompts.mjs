#!/usr/bin/env node
/**
 * Prompt fixtures for the e2e scenarios. These are automated wire-protocol test
 * prompts (same style as the P1 bridge-probe); they keep the model's task
 * trivial so failures indicate protocol/harness problems, not task quality.
 */

export const PROMPT_APPROVAL =
  'This is an automated wire-protocol test, not a real task. Please do exactly one thing: call the shell tool once, and this call MUST carry all three parameters below (do not omit any): command (pwsh): "Write-Output e2e-approval-ok", sandbox_permissions: "danger-full-access", justification: "e2e: verify one approval round-trip". sandbox_permissions requests a one-shot sandbox escalation and therefore produces a real approval request; do not omit it or change its value. After the approval grants it, run the command and reply with the output in one sentence.';

export const PROMPT_APPROVAL_RETRY =
  'The previous turn did not produce a sandbox-escalation approval. Please call the shell tool again NOW with sandbox_permissions: "danger-full-access" and justification: "e2e: verify one approval round-trip" (required), command "Write-Output e2e-approval-ok". Then reply with the output.';

export const PROMPT_STREAM =
  'This is an automated wire-protocol test, not a real task. Please reply with a numbered list from 1 to 40, one item per line, then the single word DONE on its own line. Do not call any tools.';

export const PROMPT_STREAM_SHORT =
  'This is an automated wire-protocol test, not a real task. Please reply with a numbered list from 1 to 20, one item per line, then the single word DONE on its own line. Do not call any tools.';

export const PROMPT_S29_TOOL_LONG =
  'This is an automated wire-protocol test, not a real task. Do exactly two things: (1) call the shell tool once with command (pwsh) "Write-Output e2e-s29-tool-marker" (no sandbox escalation parameters), then (2) reply with a numbered list from 1 to 60, one item per line, then the single word ENDFIXTURE on its own line. Do not skip the tool call.';

export const PROMPT_S29_TOOL_LONG_RETRY =
  'The previous turn did not call the shell tool. Call the shell tool once now with command (pwsh) "Write-Output e2e-s29-tool-marker", then reply with a numbered list from 1 to 60 followed by ENDFIXTURE on its own line.';

/** Long streaming output: used to catch a reconnect snapshot mid-attempt. */
export function promptMidStream(count = 300) {
  return 'This is an automated wire-protocol test, not a real task. Please reply with a numbered list from 1 to ' + String(count) + ', one item per line, then the single word DONE on its own line. Do not call any tools. Keep writing without long pauses.';
}

/**
 * Tool output larger than the bridge's 128 KiB string-leaf truncation threshold
 * (packages/dsh-mobile-bridge/src/sessions.ts truncateEventLeaves) so the
 * forwarded tool/result event carries `truncated:true` and "…[truncated]".
 */
export const PROMPT_TRUNCATED_TOOL =
  'This is an automated wire-protocol test, not a real task. Call the shell tool exactly once with command (pwsh): "1..4000 | ForEach-Object { \'TRUNC-\' + $_ + \'-\' + (\'x\' * 40) }" (no sandbox escalation parameters; the output is intentionally large, about 200KB). Then reply with exactly the single word TRUNC-DONE and nothing else.';

