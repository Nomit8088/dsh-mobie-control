// Keep the upstream generated record/timing codecs. Extend their actual method
// definitions before createTypertRemoteInfo compiles host and remote endpoints.
export function extendScheduleRemote(info, z) {
  const methods = info.methods;
  const update = methods['schedule/update'];
  const deletion = methods['schedule/delete'];
  const expected = update.parameters[0].strictCodec.create().shape.expected;
  const status = z.enum(['active', 'inactive', 'paused']);
  const request = z.strictObject({
    sessionId: z.string().min(1), id: z.string().min(1), expected,
    expectedStatus: status,
  });
  const error = z.strictObject({
    id: z.string().optional(),
    code: z.enum(['schedule_not_found', 'schedule_conflict', 'schedule_ended', 'subagent_session', 'request_conflict', 'run_limit_reached', 'invalid_request']),
    message: z.string().optional(),
  });
  const transitionResult = z.union([
    z.strictObject({ id: z.string(), changed: z.boolean(), record: expected, status }), error,
  ]);
  const runResult = z.union([
    z.strictObject({
      id: z.string(), requestId: z.string(), outcome: z.literal('accepted'),
      messageId: z.string(), deliveredAt: z.string(),
    }), z.strictObject({ id: z.string(), requestId: z.string(), outcome: z.literal('unknown') }), error,
  ]);
  function codec(name, schema) {
    return {
      mode: 'strict', typeSymbol: `@dsh-mobile/host-schedule-v1#${name}`,
      create: () => schema, jsonSchema: z.toJSONSchema(schema, { unrepresentable: 'any' }),
    };
  }
  function endpoint(name, input, output) {
    const parameterCodec = input && codec(`${name}:request`, input);
    return {
      service: 'schedule', invocation: { kind: 'direct' },
      parameters: input ? [{ name: 'request', source: 'json', codec: parameterCodec, strictCodec: parameterCodec }] : [],
      ...(input ? { cancellation: { parameter: 'signal' } } : {}),
      result: codec(`${name}:result`, output),
    };
  }
  for (const original of [update, deletion]) {
    const first = original.parameters[0];
    for (const field of ['codec', 'strictCodec']) {
      const prior = first[field];
      const shape = { expectedStatus: status.optional(), ...(original === deletion ? { expected: expected.optional() } : {}) };
      const schema = prior.create().extend(shape);
      first[field] = { ...prior, ...codec(`${original === deletion ? 'delete' : 'update'}:${field}`, schema) };
    }
  }
  // The original deletion result could only express a miss; CAS adds conflict.
  deletion.result = codec('delete:result', z.union([
    z.strictObject({ id: z.string(), deleted: z.literal(true) }),
    z.strictObject({ id: z.string(), deleted: z.literal(false), code: z.enum(['schedule_not_found', 'schedule_conflict']) }),
  ]));
  Object.assign(methods, {
    'schedule/capabilities': endpoint('capabilities', null, z.strictObject({
      version: z.literal(1), pause: z.literal(true), resume: z.literal(true), run: z.literal(true),
    })),
    'schedule/pause': endpoint('pause', request, transitionResult),
    'schedule/resume': endpoint('resume', request, transitionResult),
    'schedule/run': endpoint('run', request.extend({ requestId: z.string().min(1).max(200) }), runResult),
  });
  return info;
}
