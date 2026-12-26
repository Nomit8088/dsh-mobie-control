import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  makePushEventId, parsePushCapabilities, parsePushChannelRequest, parsePushChannelResponse, parsePushEventRequest,
  parsePushEventResponse, parsePushPreferencesRequest, parsePushPreferencesResponse, parsePushProviderData,
  parsePushRecipientsRequest, parsePushRecipientsResponse, parsePushResolveRequest, parsePushResolveResponse,
  parsePushStatusRequest, parsePushStatusResponse, parseWebhookDeleteRequest, parseWebhookListResponse,
  parseWebhookSaveRequest, parseWebhookTestResponse, parseWebhookView,
  BOT_GROUP_WEBHOOK_KINDS, BOT_WEBHOOK_KINDS,
  pushEventIdentityBytes, PUSH_AUTHORIZATION_LIFETIME_MS,
  PUSH_EVENT_LIFETIME_MS, PUSH_MAX_RECIPIENTS,
} from '../src/index.ts';

const id = (prefix, bytes, fill = 0) => prefix + Buffer.alloc(bytes, fill).toString('base64url');
const hostId = `h_${'a'.repeat(32)}`;
const registrationId = id('reg_', 16);
const accountId = id('acc_', 16);
const subscriptionId = id('ps_', 24);
const deliveryId = id('pd_', 24);
const eventId = `pe_${'b'.repeat(64)}`;
const requestId = 'request_1234';
const sessionId = 'host-session';
const kind = 'question/request';
const app = { schemaVersion: 1, registrationId };
const now = 1_800_000_000_000;

test('stable identity binds the source kind, host and durable sequence or pending generation', async () => {
  const input = ['cetus-push/v1', hostId, 'session/turn-ended', sessionId, 38];
  const independent = `pe_${createHash('sha256').update(JSON.stringify(input)).digest('hex')}`;
  const params = input.slice(1);
  assert.equal(Buffer.from(pushEventIdentityBytes(...params)).toString(), JSON.stringify(input));
  assert.equal(await makePushEventId(...params), independent);
  assert.notEqual(await makePushEventId(hostId, 'session/turn-ended', sessionId, 39), independent);
  assert.notEqual(await makePushEventId(hostId, 'question/request', sessionId, '38'), independent);
  assert.notEqual(await makePushEventId(hostId, 'question/request', sessionId, '41:38'),
    await makePushEventId(hostId, 'question/request', sessionId, '40:38'));
  assert.throws(() => pushEventIdentityBytes(hostId, 'session/turn-ended', sessionId, '38'), TypeError);
});

test('push registration and preferences close the schema and enforce generation and revision boundaries', () => {
  const base = { ...app, requestId, channelGeneration: 1 };
  const bind = { ...base, action: 'bind', provider: 'fcm', token: 'fake-fcm-token-1' };
  const retire = { ...base, action: 'retire' };
  const off = { ...base, hostId, revision: 3, kinds: [] };
  const ready = { schemaVersion: 1, providers: ['fcm'], capabilities: ['push/v1'] };
  const channel = { schemaVersion: 1, channelGeneration: 1, active: true };
  const subscribed = { schemaVersion: 1, revision: 3, subscriptions: [{ kind, subscriptionId }] };
  const status = { schemaVersion: 1, hostAvailable: false, channelGeneration: 1, channelActive: false, channelState: 'invalid-token' };
  for (const [parse, input] of [[parsePushChannelRequest, bind], [parsePushChannelRequest, retire],
    [parsePushPreferencesRequest, off], [parsePushPreferencesResponse, subscribed], [parsePushChannelResponse, channel],
    [parsePushCapabilities, ready], [parsePushStatusRequest, { ...app, hostId }], [parsePushStatusResponse, status]]) {
    assert.deepEqual(parse(input), input);
    assert.equal(parse({ ...input, extra: true }), null);
  }
  assert.equal(parsePushChannelRequest({ ...bind, channelGeneration: 0 }), null);
  assert.equal(parsePushChannelRequest({ ...retire, token: bind.token }), null);
  assert.equal(parsePushChannelRequest({ ...bind, token: 'abc\nHeader:secret' }), null);
  assert.equal(parsePushChannelRequest({ ...bind, provider: 'other' }), null);
  assert.equal(parsePushChannelResponse({ ...channel, active: 'true' }), null);
  assert.equal(parsePushCapabilities({ ...ready, providers: [] }), null);
  assert.equal(parsePushPreferencesRequest({ ...off, kinds: [kind, kind] }), null);
  assert.equal(parsePushPreferencesResponse({ ...subscribed, subscriptions: [...subscribed.subscriptions,
    { kind: 'approval/request', subscriptionId }] }), null);
  assert.equal(parsePushStatusResponse({ ...status, channelActive: true }), null);
  assert.equal(parsePushStatusResponse({ ...status, channelState: 'missing' }), null);
  const hostile = { ...bind, get token() { assert.fail('must not invoke getters'); } };
  assert.equal(parsePushChannelRequest(hostile), null);
});

test('authorized snapshot, tombstone and resolve enforce routing fields and short evidence', () => {
  const target = { kind, sessionId, pendingId: 'pending:2' };
  const auth = { revision: 2, policyRevision: 5, aclRevision: 1, checkedAt: now,
    expiresAt: now + PUSH_AUTHORIZATION_LIFETIME_MS, subscriptionIds: [subscriptionId] };
  const publish = { schemaVersion: 1, action: 'publish', requestId, eventId, ...target, occurredAt: now,
    expiresAt: now + PUSH_EVENT_LIFETIME_MS, authorization: auth };
  const revoke = { schemaVersion: 1, action: 'revoke', requestId, eventId, expiresAt: publish.expiresAt };
  const recorded = { schemaVersion: 1, state: 'recorded', eventId, authorizationRevision: 2, queued: 1, accepted: 0, invalidated: 0 };
  const resolve = { schemaVersion: 1, eventId, hostId, expiresAt: auth.expiresAt, ...target };
  const recipient = { accountId, registrationId, subscriptionId };
  const roster = { schemaVersion: 1, policyRevision: 5, recipients: [recipient] };
  assert.deepEqual(parsePushEventRequest(publish), publish);
  assert.deepEqual(parsePushEventRequest(revoke), revoke);
  assert.deepEqual(parsePushEventResponse(recorded), recorded);
  assert.deepEqual(parsePushEventResponse({ schemaVersion: 1, state: 'revoked', eventId }), { schemaVersion: 1, state: 'revoked', eventId });
  assert.deepEqual(parsePushRecipientsRequest({ schemaVersion: 1, kind }), { schemaVersion: 1, kind });
  assert.deepEqual(parsePushRecipientsResponse(roster), roster);
  assert.deepEqual(parsePushResolveRequest({ ...app, deliveryId }), { ...app, deliveryId });
  assert.deepEqual(parsePushResolveResponse(resolve), resolve);
  assert.equal(parsePushEventRequest({ ...publish, kind: 'session/turn-ended' }), null);
  const { pendingId, ...missingPending } = publish;
  assert.equal(parsePushEventRequest(missingPending), null);
  assert.equal(parsePushResolveResponse({ ...resolve, target: 'https://unexpected.example.com' }), null);
  assert.equal(parsePushEventRequest({ ...publish, expiresAt: publish.expiresAt + 1 }), null);
  for (const authorization of [{ ...auth, expiresAt: auth.expiresAt + 1 }, { ...auth, subscriptionIds: [subscriptionId, subscriptionId] },
    { ...auth, aclRevision: 0 }, { ...auth, subscriptionIds: Array.from({ length: PUSH_MAX_RECIPIENTS + 1 }, (_, i) => id('ps_', 24, i)) }]) {
    assert.equal(parsePushEventRequest({ ...publish, authorization }), null);
  }
  assert.equal(parsePushRecipientsResponse({ ...roster, recipients: [recipient, { ...recipient, subscriptionId: id('ps_', 24, 1) }] }), null);
});

test('provider receives only exact opaque data strings', () => {
  const wire = { v: '1', deliveryId, subscriptionId, eventId, channelGeneration: '1', expiresAt: String(now) };
  assert.deepEqual(parsePushProviderData(wire), wire);
  for (const patch of [{ v: 1 }, { v: '2' }, { channelGeneration: 1 }, { channelGeneration: '01' }, { channelGeneration: '-1' },
    { expiresAt: '9007199254740992' }, { expiresAt: '1e5' }, { eventId: eventId.toUpperCase() }, { sessionId }, { kind }]) {
    assert.equal(parsePushProviderData({ ...wire, ...patch }), null);
  }
});

test('multi-provider capabilities, account authorizations, and webhook contracts validate strictly', () => {
  const webhookOnly = { schemaVersion: 1, capabilities: ['push/v1'], providers: ['webhook'] };
  const both = { schemaVersion: 1, capabilities: ['push/v1'], providers: ['fcm', 'webhook'] };
  assert.deepEqual(parsePushCapabilities(webhookOnly), webhookOnly);
  assert.deepEqual(parsePushCapabilities(both), both);
  assert.equal(parsePushCapabilities({ schemaVersion: 1, capabilities: [], providers: ['webhook'] }), null);
  assert.equal(parsePushChannelRequest({ ...app, requestId, channelGeneration: 1, action: 'bind', provider: 'webhook', token: 'fake-token-123456' }), null);

  const rosterV2 = { schemaVersion: 1, policyRevision: 5, recipients: [], accountRecipients: [{ accountId }] };
  assert.deepEqual(parsePushRecipientsResponse(rosterV2), rosterV2);
  assert.equal(parsePushRecipientsResponse({ ...rosterV2, accountRecipients: [{ accountId }, { accountId }] }), null);

  const publishV2 = {
    schemaVersion: 1, action: 'publish', requestId, eventId, kind, sessionId, pendingId: 'p_1',
    occurredAt: now, expiresAt: now + PUSH_EVENT_LIFETIME_MS,
    authorization: {
      revision: 1, policyRevision: 5, aclRevision: null, checkedAt: now,
      expiresAt: now + PUSH_AUTHORIZATION_LIFETIME_MS, subscriptionIds: [],
      accountAuthorizations: [{ accountId, online: false }],
    },
  };
  assert.deepEqual(parsePushEventRequest(publishV2), publishV2);

  const webhookId = id('wh_', 16);
  const saveReq = {
    schemaVersion: 1, webhookId: null, name: '飞书群通知', channel: 'feishu',
    url: 'https://open.feishu.cn/open-apis/bot/v2/hook/abc', secret: 'my-secret', clearSecret: false,
    enabled: true, hostIds: [hostId], kinds: ['approval/request', 'question/request'],
    whenOfflineOnly: true, cooldownSeconds: 60,
  };
  assert.deepEqual(parseWebhookSaveRequest(saveReq), saveReq);
  assert.equal(parseWebhookSaveRequest({ ...saveReq, url: null }), null);
  assert.equal(parseWebhookSaveRequest({ ...saveReq, clearSecret: true }), null);
  assert.equal(parseWebhookSaveRequest({ ...saveReq, kinds: [] }), null);
  assert.equal(parseWebhookSaveRequest({ ...saveReq, channel: 'sms' }), null);
  assert.deepEqual(parseWebhookSaveRequest({ ...saveReq, webhookId, url: null, secret: null }), { ...saveReq, webhookId, url: null, secret: null });

  const view = {
    webhookId, name: '飞书群通知', channel: 'feishu', urlMask: 'https://open.feishu.cn/open-apis/bot/v2/hook/****cdef',
    hasSecret: true, enabled: true, hostIds: [hostId], kinds: ['approval/request'],
    whenOfflineOnly: true, cooldownSeconds: 60, createdAt: now, updatedAt: now,
    consecutiveFailures: 0, circuitOpenUntil: null, lastDeliveredAt: null, lastFailedAt: null, lastErrorCode: null,
  };
  assert.deepEqual(parseWebhookListResponse({ schemaVersion: 1, enabled: true, maxPerAccount: 8, webhooks: [view] }),
    { schemaVersion: 1, enabled: true, maxPerAccount: 8, webhooks: [view] });
  assert.deepEqual(parseWebhookDeleteRequest({ schemaVersion: 1, webhookId }), { schemaVersion: 1, webhookId });
  assert.deepEqual(parseWebhookTestResponse({ schemaVersion: 1, webhookId, ok: true, errorCode: null, httpStatus: 200, webhook: view }),
    { schemaVersion: 1, webhookId, ok: true, errorCode: null, httpStatus: 200, webhook: view });

  // CET-20 Stage 4: optional Bot & group webhook extensions remain strictly backward compatible.
  assert.deepEqual(BOT_WEBHOOK_KINDS, ['bot/turn-ended', 'bot/confirm-request', 'bot/schedule-fired']);
  assert.deepEqual(BOT_GROUP_WEBHOOK_KINDS, ['bot/group-message', 'bot/group-mention', 'bot/group-confirm-request']);

  const botAndGroupReq = {
    ...saveReq,
    hostIds: [],
    kinds: [],
    includeBots: true,
    botKinds: ['bot/confirm-request', 'bot/turn-ended'],
    includeGroups: true,
    groupKinds: ['bot/group-mention', 'bot/group-message'],
  };
  assert.deepEqual(parseWebhookSaveRequest(botAndGroupReq), botAndGroupReq);
  assert.equal(parseWebhookSaveRequest({ ...botAndGroupReq, botKinds: [] }), null);
  assert.equal(parseWebhookSaveRequest({ ...botAndGroupReq, groupKinds: [] }), null);
  assert.equal(parseWebhookSaveRequest({ ...botAndGroupReq, botKinds: ['bot/task-milestone'] }), null);
  assert.equal(parseWebhookSaveRequest({ ...botAndGroupReq, groupKinds: ['bot/unknown'] }), null);
  assert.equal(parseWebhookSaveRequest({ ...botAndGroupReq, includeBots: false, includeGroups: false }), null);
  assert.deepEqual(
    parseWebhookSaveRequest({ ...saveReq, includeBots: false, botKinds: [], includeGroups: false, groupKinds: [] }),
    { ...saveReq, includeBots: false, botKinds: [], includeGroups: false, groupKinds: [] },
  );
  const botAndGroupView = {
    ...view,
    hostIds: [],
    kinds: [],
    includeBots: true,
    botKinds: ['bot/confirm-request'],
    includeGroups: true,
    groupKinds: ['bot/group-mention'],
  };
  assert.deepEqual(parseWebhookView(botAndGroupView), botAndGroupView);
  assert.equal(parseWebhookView({ ...view, kinds: [] }), null);
  assert.equal(parseWebhookView({ ...view, extra: 1 }), null);
});
