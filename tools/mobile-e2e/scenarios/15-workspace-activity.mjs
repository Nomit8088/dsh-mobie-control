#!/usr/bin/env node
/**
 * workspace-activity: `workspace/list.runningCount` over a real dsh+bridge.
 *
 * The home screen's workspace strip and picker report 「N 运行中」 for workspaces
 * the user is NOT looking at. That is only possible because the host counts
 * running sessions per workspace on the same scan that produces `sessionCount`
 * (protocol §5.8.1) — the phone holds just the CURRENT workspace's session page,
 * so its own rows can never answer the question for any other workspace.
 *
 * This scenario proves the wire contract the phone relies on:
 *   1. every workspace row carries an integer `runningCount`;
 *   2. a freshly created session is NOT counted as running (no false positives);
 *   3. `runningCount` never exceeds `sessionCount` for the same row.
 *
 * It deliberately does not start a real LLM turn: doing so would make the
 * assertion depend on provider latency, and the counting rule is what this
 * scenario is pinning down. A live running turn is exercised by the r-series.
 */
import { createClientEventSink } from '../lib/wire.mjs';

export default {
  id: 'workspace-activity',
  name: 'workspace/list carries a per-workspace runningCount (home strip / picker counts)',
  stage: 2,
  needs: { hosts: 1, app: true },
  async run(ctx) {
    const phone = await ctx.newPhone(0, 'phone-workspace-activity');
    const { sink, events } = createClientEventSink();
    const client = ctx.createAppClientImpl(phone, events);
    await client.connectHost(phone.binding);

    // A host with no workspace registry must not be forced to answer: the
    // capability is conditional (§3.5), and the phone hides the whole strip.
    const caps = client.capabilities ?? [];
    if (!caps.includes('workspace/list')) {
      ctx.assertStep(
        'workspace-activity/not-advertised',
        true,
        'host advertises no workspace/list, so the phone shows no workspace strip (legacy-host path)',
      );
      await client.disconnect({ stopReconnect: true });
      return { skipped: 'no workspace/list capability' };
    }

    // Create a session first: an empty computer would make every count zero and
    // the shape assertion would prove nothing.
    const created = await client.createSession({ cwd: ctx.workspaceDir });
    ctx.assertStep(
      'workspace-activity/session-created',
      created && typeof created.sessionId === 'string' && created.sessionId.length > 0,
      'session/create returned ' + (created && created.sessionId),
    );

    const list = await client.refreshWorkspaces();
    ctx.assertStep(
      'workspace-activity/list-present',
      list !== null && Array.isArray(list.items) && list.items.length > 0,
      'workspace/list returned ' + (list === null ? 'null' : String(list.items.length)) + ' workspace(s)',
    );

    // 1. Every row must carry an integer runningCount. This is the field the
    //    phone's 「N 运行中」 badge reads; a missing one degrades to silence.
    const malformed = list.items.filter(
      (workspace) => !Number.isSafeInteger(workspace.runningCount) || workspace.runningCount < 0,
    );
    ctx.assertStep(
      'workspace-activity/running-count-integer',
      malformed.length === 0,
      'every workspace row carries a non-negative integer runningCount' +
        (malformed.length === 0
          ? ''
          : ' (offending: ' + malformed.map((workspace) => workspace.title).join(', ') + ')'),
      { items: list.items.map((workspace) => ({ title: workspace.title, runningCount: workspace.runningCount })) },
    );

    // 2. The idle session just created must not be reported as running. This is
    //    the false-positive guard: a badge that lights up for nothing trains the
    //    user to ignore it.
    const createdWorkspace = list.items.find((workspace) => workspace.sessionCount > 0);
    ctx.assertStep(
      'workspace-activity/new-session-not-running',
      createdWorkspace !== undefined && createdWorkspace.runningCount === 0,
      'the freshly created (idle) session does not raise any workspace runningCount' +
        (createdWorkspace === undefined ? '' : ' (checked 「' + createdWorkspace.title + '」)'),
    );

    // 3. A workspace cannot have more running sessions than sessions at all.
    const overcounted = list.items.filter((workspace) => workspace.runningCount > workspace.sessionCount);
    ctx.assertStep(
      'workspace-activity/within-session-count',
      overcounted.length === 0,
      'runningCount never exceeds sessionCount on the same row' +
        (overcounted.length === 0
          ? ''
          : ' (offending: ' + overcounted.map((workspace) => workspace.title).join(', ') + ')'),
    );

    // 4. The session counts stay consistent with the visible list, which is what
    //    the picker's 「N 个会话」 shows next to the new badge.
    const sessions = await client.refreshSessions();
    const visibleByWorkspace = new Map();
    for (const session of sessions) {
      if (session.workspaceId === undefined) continue;
      visibleByWorkspace.set(session.workspaceId, (visibleByWorkspace.get(session.workspaceId) ?? 0) + 1);
    }
    const mismatched = list.items.filter(
      (workspace) => (visibleByWorkspace.get(workspace.workspaceId) ?? 0) > workspace.sessionCount,
    );
    ctx.assertStep(
      'workspace-activity/counts-consistent',
      mismatched.length === 0,
      'no workspace reports fewer sessions than the list actually shows for it',
    );

    await client.disconnect({ stopReconnect: true });
    return {
      workspaces: list.items.length,
      totalRunning: list.items.reduce((sum, workspace) => sum + workspace.runningCount, 0),
      sessions: sessions.length,
    };
  },
};
