import test from 'node:test';
import assert from 'node:assert/strict';
import {
  APP_EVENTS_CAPABILITY,
  APP_EVENTS_CAPABILITY_HEADER,
  PRIVATE_APPROVAL_HEADER,
  APP_EVENT_STREAM_PATH,
  APP_EVENT_STREAM_PROTOCOL,
  appEventTargetKey,
  isAppEventUrgentKind,
  isValidAppEventTargetKey,
  parseAppEventClientFrame,
  parseAppEventServerFrame,
  parsePushCapabilities,
  platformCanonicalJson,
} from '../src/index.ts';

const HOST_ID = `h_${'1'.repeat(32)}`;
const DEVICE_ID = `d_${'2'.repeat(32)}`;
const NODE_ID = `bn_${'3'.repeat(32)}`;
const BOT_ID = `bot_${'a'.repeat(16)}`;
const GROUP_ID = 'grp_team_01';
const REG_ID = `reg_${Buffer.alloc(16, 4).toString('base64url')}`;
const LOGIN_TOKEN = Buffer.alloc(32, 5).toString('base64url');
const KEY_FP = 'a'.repeat(64);
const NONCE = Buffer.alloc(32, 6).toString('base64url');
const SIG = Buffer.alloc(64, 7).toString('base64url');
const PE_ID = `pe_${'c'.repeat(64)}`;
const BPE_ID = `bpe_${'d'.repeat(64)}`;
const BGE_ID = `bge_${'e'.repeat(64)}`;

function sampleProof() {
  return {
    schemaVersion: 1,
    purpose: 'app-proof',
    issuer: DEVICE_ID,
    audience: { kind: 'platform', platformId: 'plat_test' },
    kid: KEY_FP,
    payload: {
      schemaVersion: 1,
      keyFingerprint: KEY_FP,
      challenge: {
        schemaVersion: 1,
        challengeId: `ch_${Buffer.alloc(16, 8).toString('base64url')}`,
        nonce: NONCE,
        purpose: 'app-register',
        issuer: DEVICE_ID,
        audience: { kind: 'platform', platformId: 'plat_test' },
        subject: null,
        origin: 'https://platform.example.com',
        method: 'GET',
        path: APP_EVENT_STREAM_PATH,
        bodyDigest: 'f'.repeat(64),
        connectionNonce: null,
        loginSessionId: `ls_${Buffer.alloc(16, 9).toString('base64url')}`,
        leaseId: null,
        bindingId: null,
        issuedAt: 1_000,
        expiresAt: 61_000,
      },
    },
    signature: SIG,
  };
}

test('app-events constants and backward-compatible capability parsing', () => {
  assert.equal(APP_EVENT_STREAM_PATH, '/api/v1/app/events');
  assert.equal(APP_EVENT_STREAM_PROTOCOL, 'cetus.app-events.v1');
  assert.equal(APP_EVENTS_CAPABILITY, 'app-events/v1');
  assert.equal(APP_EVENTS_CAPABILITY_HEADER, 'x-cetus-app-events');
  assert.equal(PRIVATE_APPROVAL_HEADER, 'x-cetus-private-approval');
  const privateCaps = { schemaVersion: 1, capabilities: [], providers: [], privateApproval: true };
  assert.equal(parsePushCapabilities(privateCaps), null);
  const accepted = { ...privateCaps, appEvents: ['app-events/v1'] };
  assert.deepEqual(parsePushCapabilities(accepted), accepted);
  assert.equal(parsePushCapabilities({ ...accepted, privateApproval: false }), null);

  // Legacy shapes stay 100% valid
  assert.deepEqual(parsePushCapabilities({ schemaVersion: 1, capabilities: [], providers: [] }), {
    schemaVersion: 1,
    capabilities: [],
    providers: [],
  });
  assert.deepEqual(parsePushCapabilities({ schemaVersion: 1, capabilities: ['push/v1'], providers: ['fcm'] }), {
    schemaVersion: 1,
    capabilities: ['push/v1'],
    providers: ['fcm'],
  });
  // Optional appEvents capability works even without FCM or Webhook
  assert.deepEqual(
    parsePushCapabilities({ schemaVersion: 1, capabilities: [], providers: [], appEvents: ['app-events/v1'] }),
    { schemaVersion: 1, capabilities: [], providers: [], appEvents: ['app-events/v1'] },
  );
  // Reject invalid appEvents entries
  assert.equal(
    parsePushCapabilities({ schemaVersion: 1, capabilities: [], providers: [], appEvents: [] }),
    null,
  );
  assert.equal(
    parsePushCapabilities({ schemaVersion: 1, capabilities: [], providers: [], appEvents: ['unknown/v1'] }),
    null,
  );
});

test('app-events client frames strictly validate auth/state/pong and reject extra fields', () => {
  const auth = {
    t: 'event/auth',
    schemaVersion: 1,
    deviceId: DEVICE_ID,
    registrationId: REG_ID,
    loginToken: LOGIN_TOKEN,
    proof: sampleProof(),
    afterSeq: 12,
    clientState: 'foreground',
  };
  assert.deepEqual(parseAppEventClientFrame(auth), auth);
  assert.deepEqual(parseAppEventClientFrame({ ...auth, privateApproval: true }), { ...auth, privateApproval: true });
  assert.equal(parseAppEventClientFrame({ ...auth, privateApproval: 1 }), null);
  assert.equal(parseAppEventClientFrame({ t: 'event/state', clientState: 'background', privateApproval: true }), null);
  assert.equal(parseAppEventClientFrame({ ...auth, extra: 'leak' }), null);
  assert.equal(parseAppEventClientFrame({ ...auth, afterSeq: -1 }), null);
  assert.equal(parseAppEventClientFrame({ ...auth, loginToken: 'short' }), null);
  assert.equal(parseAppEventClientFrame({ ...auth, proof: { ...auth.proof, purpose: 'host-proof' } }), null);

  assert.deepEqual(parseAppEventClientFrame({ t: 'event/state', clientState: 'background' }), {
    t: 'event/state',
    clientState: 'background',
  });
  assert.equal(parseAppEventClientFrame({ t: 'event/state', clientState: 'away' }), null);
  assert.deepEqual(parseAppEventClientFrame({ t: 'event/pong', at: 1_234 }), { t: 'event/pong', at: 1_234 });
  assert.equal(parseAppEventClientFrame({ t: 'event/pong', at: 0 }), null);
});

test('app-events server frames enforce domain prefix isolation and zero content', () => {
  const ready = { t: 'event/ready', serverTime: 1000, latestSeq: 5, truncated: false, heartbeatMs: 30_000 };
  assert.deepEqual(parseAppEventServerFrame(ready), ready);
  assert.equal(parseAppEventServerFrame({ ...ready, secret: 'nope' }), null);

  const dshTurn = {
    t: 'event/signal',
    seq: 1,
    eventId: PE_ID,
    domain: 'dsh',
    kind: 'session/turn-ended',
    urgent: false,
    occurredAt: 1_000,
    expiresAt: 61_000,
    target: { hostId: HOST_ID, sessionId: 'sess_1' },
  };
  assert.deepEqual(parseAppEventServerFrame(dshTurn), dshTurn);
  assert.equal(appEventTargetKey('dsh', dshTurn.target), `host:${HOST_ID}`);
  assert.equal(parseAppEventServerFrame({ ...dshTurn, eventId: BPE_ID }), null);
  assert.equal(parseAppEventServerFrame({ ...dshTurn, target: { ...dshTurn.target, text: 'leak' } }), null);
  assert.equal(parseAppEventServerFrame({ ...dshTurn, kind: 'approval/request' }), null);

  const dshApproval = {
    ...dshTurn,
    seq: 2,
    kind: 'approval/request',
    urgent: true,
    replay: true,
    target: { hostId: HOST_ID, sessionId: 'sess_1', pendingId: 'p_1' },
  };
  assert.deepEqual(parseAppEventServerFrame(dshApproval), dshApproval);

  const botConfirm = {
    t: 'event/signal',
    seq: 3,
    eventId: BPE_ID,
    domain: 'bot',
    kind: 'bot/confirm-request',
    urgent: true,
    occurredAt: 2_000,
    expiresAt: 62_000,
    target: { nodeId: NODE_ID, botId: BOT_ID, threadId: 'main:1', confirmId: 'cfm_1' },
  };
  assert.deepEqual(parseAppEventServerFrame(botConfirm), botConfirm);
  assert.equal(appEventTargetKey('bot', botConfirm.target), `bot:${NODE_ID}:${BOT_ID}`);
  assert.equal(parseAppEventServerFrame({ ...botConfirm, eventId: BGE_ID }), null);
  assert.equal(parseAppEventServerFrame({ ...botConfirm, target: { nodeId: NODE_ID, botId: BOT_ID, threadId: 'main:1' } }), null);

  const groupMention = {
    t: 'event/signal',
    seq: 4,
    eventId: BGE_ID,
    domain: 'bot-group',
    kind: 'bot/group-mention',
    urgent: true,
    occurredAt: 3_000,
    expiresAt: 63_000,
    target: { nodeId: NODE_ID, groupId: GROUP_ID, shared: true, mentioned: true },
  };
  assert.deepEqual(parseAppEventServerFrame(groupMention), groupMention);
  assert.equal(appEventTargetKey('bot-group', groupMention.target), `shared:${NODE_ID}:${GROUP_ID}`);
  assert.equal(parseAppEventServerFrame({ ...groupMention, eventId: PE_ID }), null);
  // Shared group cannot carry bot/group-confirm-request
  assert.equal(
    parseAppEventServerFrame({
      ...groupMention,
      kind: 'bot/group-confirm-request',
      target: { nodeId: NODE_ID, groupId: GROUP_ID, shared: true, confirmId: 'cfm_g' },
    }),
    null,
  );
  // Personal group confirm request works
  assert.ok(
    parseAppEventServerFrame({
      ...groupMention,
      kind: 'bot/group-confirm-request',
      target: { nodeId: NODE_ID, groupId: GROUP_ID, shared: false, confirmId: 'cfm_g' },
    }),
  );

  const replayEnd = { t: 'event/replay-end', latestSeq: 4, replayedCount: 2 };
  assert.deepEqual(parseAppEventServerFrame(replayEnd), replayEnd);

  const revoked = {
    t: 'event/revoked',
    seq: 5,
    eventId: BGE_ID,
    domain: 'bot-group',
    targetKey: `shared:${NODE_ID}:${GROUP_ID}`,
    revokedAt: 4_000,
  };
  assert.deepEqual(parseAppEventServerFrame(revoked), revoked);
  assert.equal(parseAppEventServerFrame({ ...revoked, targetKey: `host:${HOST_ID}` }), null);
  assert.equal(parseAppEventServerFrame({ ...revoked, eventId: BPE_ID }), null);

  assert.equal(isValidAppEventTargetKey('dsh', `host:${HOST_ID}`), true);
  assert.equal(isValidAppEventTargetKey('dsh', `bot:${NODE_ID}:${BOT_ID}`), false);
  assert.equal(isValidAppEventTargetKey('bot-group', `group:${NODE_ID}:${GROUP_ID}`), true);
  assert.equal(isValidAppEventTargetKey('bot-group', `shared:${NODE_ID}:${GROUP_ID}`), true);

  assert.equal(isAppEventUrgentKind('approval/request'), true);
  assert.equal(isAppEventUrgentKind('bot/confirm-request'), true);
  assert.equal(isAppEventUrgentKind('bot/group-mention'), true);
  assert.equal(isAppEventUrgentKind('bot/group-confirm-request'), true);
  assert.equal(isAppEventUrgentKind('session/turn-ended'), false);
  assert.equal(isAppEventUrgentKind('bot/group-message'), false);
  assert.equal(isAppEventUrgentKind('bot/task-milestone'), false);

  assert.deepEqual(parseAppEventServerFrame({ t: 'event/ping', at: 5_000 }), { t: 'event/ping', at: 5_000 });
  assert.deepEqual(parseAppEventServerFrame({ t: 'event/error', code: 'auth/invalid' }), { t: 'event/error', code: 'auth/invalid' });
  assert.equal(parseAppEventServerFrame({ t: 'event/error', code: 'Bad Code!' }), null);

  // Confirm round-trip canonical JSON has no body leakage
  assert.equal(platformCanonicalJson(groupMention).includes('text'), false);
});
