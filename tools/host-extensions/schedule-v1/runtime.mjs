import { isDeepStrictEqual } from 'node:util';

export const CAPABILITIES = Object.freeze({ version: 1, pause: true, resume: true, run: true });
export const RUN_REQUEST_LIMIT = 1000;
const statuses = new Set(['active', 'inactive', 'paused']);

// Added to the existing schedule domain, not a second scheduler or delivery queue.
export function runRequestsSchema(z) {
  return z.array(z.object({
    requestId: z.string().min(1).max(200),
    expected: z.string(),
    expectedStatus: z.enum(['active', 'inactive', 'paused']),
    outcome: z.enum(['accepted', 'unknown']),
    messageId: z.string().optional(),
    deliveredAt: z.string().optional(),
  }).strict()).max(RUN_REQUEST_LIMIT).refine(
    (entries) => new Set(entries.map((entry) => entry.requestId)).size === entries.length,
    { message: 'Manual run request identities must be unique within a task' },
  );
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
}

export function sameRecord(a, b) {
  return isDeepStrictEqual(a, b);
}

function validRequest(request) {
  return request !== null && typeof request === 'object'
    && typeof request.id === 'string' && typeof request.sessionId === 'string'
    && statuses.has(request.expectedStatus) && request.expected?.id === request.id;
}

function miss(request, code) {
  return { id: request?.id ?? '', code };
}

function checkCurrent(current, request) {
  if (!current || current.sessionId !== request.sessionId) return miss(request, 'schedule_not_found');
  if (!sameRecord(current.record, request.expected) || current.status !== request.expectedStatus) {
    return miss(request, 'schedule_conflict');
  }
  if (current.status === 'inactive') return miss(request, 'schedule_ended');
}

export function transition(service, request, status, signal) {
  return service.serialize(async () => {
    if (!validRequest(request)) return miss(request, 'invalid_request');
    const tasks = (await service.getDomain()).table('tasks');
    signal?.throwIfAborted();
    const current = tasks.get(request.id);
    const error = checkCurrent(current, request);
    if (error) return error;
    if (status === 'active') {
      const refusal = service.reminderTargetRefusal(request.sessionId);
      if (refusal) return refusal;
    }
    const changed = current.status !== status;
    if (changed) {
      await tasks.put(request.id, { ...current, status });
      service.emitChanged();
      service.runtime?.requestDrive();
    }
    return { id: request.id, changed, record: current.record, status };
  });
}

function runResult(id, entry) {
  const { requestId, outcome, messageId, deliveredAt } = entry;
  return {
    id, requestId, outcome,
    ...(messageId === undefined ? {} : { messageId }),
    ...(deliveredAt === undefined ? {} : { deliveredAt }),
  };
}

// Reserve before any followup. A crash, flush failure, or final-write failure leaves
// an unknown reservation; replay returns it without ever sending a second message.
export function runOnce(service, request, signal, helpers) {
  return service.serialize(async () => {
    if (!validRequest(request) || typeof request.requestId !== 'string'
      || !request.requestId.trim() || request.requestId.length > 200) return miss(request, 'invalid_request');
    const tasks = (await service.getDomain()).table('tasks');
    signal?.throwIfAborted();
    const current = tasks.get(request.id);
    if (!current || current.sessionId !== request.sessionId) return miss(request, 'schedule_not_found');
    const expected = JSON.stringify(canonical(request.expected));
    const entries = current.runRequests ?? [];
    const existing = entries.find((entry) => entry.requestId === request.requestId);
    if (existing) {
      if (existing.expected !== expected || existing.expectedStatus !== request.expectedStatus) {
        return miss(request, 'request_conflict');
      }
      return runResult(request.id, existing);
    }
    const error = checkCurrent(current, request);
    if (error) return error;
    const refusal = service.reminderTargetRefusal(request.sessionId);
    if (refusal) return refusal;
    // Never evict deduplication entries while the schedule identity still exists.
    if (entries.length >= RUN_REQUEST_LIMIT) return miss(request, 'run_limit_reached');
    const reservation = { requestId: request.requestId, expected, expectedStatus: request.expectedStatus, outcome: 'unknown' };
    const reserved = { ...current, runRequests: [...entries, reservation] };
    await tasks.put(request.id, reserved);
    try {
      const resolved = await service.ctx.sessionController.resolveAgent(request.sessionId);
      if ('error' in resolved) throw resolved.error;
      signal?.throwIfAborted();
      if (service.stopping) throw new Error('Schedule service is stopping');
      const scheduledAt = new Date(Date.now()).toISOString();
      const message = helpers.createUserMessage({
        content: [{ type: 'text', text: `Manual immediate run of reminder ${current.record.id}. The saved timing rule is unchanged.\n\n${helpers.renderReminderFraming({ ...current.record, scheduledAt })}` }],
        source: { kind: 'schedule' },
      });
      resolved.agent.followup(message);
      if (!await service.ctx.sessions.flush(resolved.agent.session)) {
        throw new Error('Session persistence did not acknowledge the reminder');
      }
      const deliveredAt = new Date(Date.now()).toISOString();
      const accepted = { ...reservation, outcome: 'accepted', messageId: message.id, deliveredAt };
      await tasks.put(request.id, {
        ...reserved,
        ...helpers.appendDelivery(reserved, { scheduledAt, deliveredAt, messageId: message.id }, service.retention),
        runRequests: [...entries, accepted],
      });
      service.emitChanged();
      return runResult(request.id, accepted);
    } catch (error) {
      service.ctx.logger.warn(`schedule: manual request ${JSON.stringify(request.requestId)} remains unknown: ${String(error)}`);
      return runResult(request.id, reservation);
    }
  });
}
