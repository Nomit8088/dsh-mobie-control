import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  makePushEventId, parsePushCapabilities, parsePushChannelRequest, parsePushChannelResponse, parsePushEventRequest,
  parsePushEventResponse, parsePushPreferencesRequest, parsePushPreferencesResponse, parsePushProviderData,
  parsePushRecipientsRequest, parsePushRecipientsResponse, parsePushResolveRequest, parsePushResolveResponse,
  parsePushStatusRequest, parsePushStatusResponse, pushEventIdentityBytes, PUSH_AUTHORIZATION_LIFETIME_MS,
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
