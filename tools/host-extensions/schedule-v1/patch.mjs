import { readFile } from 'node:fs/promises';

export const VERSION = '0.2.1-rc.2';
export const HASHES = Object.freeze({
  'package.json': 'a073a465ebc217b23d0bcae38ea7894745d46fd605abdfe369f051b5d5e6de8e',
  'lib/index.js': '022b9f191b6ca0f4b0f26625afc49f375933068a42712c0a75e94e439d7e6d0e',
  'lib/typert.host.js': 'd41bfc4d30142f90516e2d2e5338caed1ae75fccbd5e84d869f45f7cd4d2c129',
  'lib/typert.remote-client.js': '7a492371d30b3b351d15f0e68d8cdddcb45ba8c7a31f124d356336639d843d81',
  'lib/typert.remote-client.d.ts': 'ae6cda018af786652cb922aec3968682345f2506a2c29cc3739b905314736d60',
  'lib/types/index.d.ts': '1f683f0c7a80ae940ab535e212cb81582676568d159dc9b39ff2ccb60dfbe480',
  'lib/types/types.d.ts': '83d232cca3b8ca518e25e6a33a8ee75ff5dc24110afe7c194d4258760264ca57',
  'lib/types/storage.d.ts': 'beaae74d1c1487ec2549d37eeec7273ea1ccbc93ef90319d91f422ac1357a379',
});

function once(text, old, replacement) {
  if (text.split(old).length !== 2) throw new Error(`Unsupported upstream patch anchor: ${old.slice(0, 100)}`);
  return text.replace(old, replacement);
}

export async function outputs(originals) {
  const files = new Map(originals);
  let code = files.get('lib/index.js');
  code = `import { CAPABILITIES, transition, runOnce, runRequestsSchema, sameRecord } from './mobile-schedule-v1/runtime.mjs';\n${code}`;
  code = once(code, 'status: z$1.enum(["active", "inactive"]).default("active"),', 'status: z$1.enum(["active", "inactive", "paused"]).default("active"),\n\t\trunRequests: runRequestsSchema(z$1).optional(),');
  const decorators = ['capabilities', 'pause', 'resume', 'run'].map((name) => `\t\t\t__esDecorate(this, null, [Remote('${name}')], {
                kind: 'method', name: '${name}', static: false, private: false,
                access: { has: (obj) => '${name}' in obj, get: (obj) => obj.${name} }, metadata: _metadata,
            }, null, _instanceExtraInitializers);`).join('\n');
  code = once(code, '\t\t\tif (_metadata) Object.defineProperty(this, Symbol.metadata, {', `${decorators}\n\t\t\tif (_metadata) Object.defineProperty(this, Symbol.metadata, {`);
  code = once(code, '\t\tasync list(request) {', `        capabilities() { return CAPABILITIES; }
        pause(request, signal) { return transition(this, request, 'paused', signal); }
        resume(request, signal) { return transition(this, request, 'active', signal); }
        run(request, signal) { return runOnce(this, request, signal, { createUserMessage, appendDelivery, renderReminderFraming }); }
\t\tasync list(request) {`);
  code = once(code, '\t\t\t\tawait tasks.delete(request.id);', `                if ((request.expected !== undefined && !sameRecord(current.record, request.expected))
                    || (request.expectedStatus !== undefined && current.status !== request.expectedStatus)) {
                    return { id: request.id, deleted: false, code: 'schedule_conflict' };
                }
\t\t\t\tawait tasks.delete(request.id);`);
  code = once(code, '\t\t\t\tif (current.status === "inactive") return {', `                if (request.expectedStatus !== undefined && current.status !== request.expectedStatus) {
                    return { id: request.id, updated: false, code: 'schedule_conflict' };
                }
\t\t\t\tif (current.status === "inactive") return {`);
  code = once(code, 'const active = [...tasks.entries()].filter(([, task]) => task.sessionId === sessionId && task.status === "active")', 'const active = [...tasks.entries()].filter(([, task]) => task.sessionId === sessionId && (task.status === "active" || task.status === "paused"))');
  files.set('lib/index.js', code);
  for (const path of ['lib/typert.host.js', 'lib/typert.remote-client.js']) {
    let remote = files.get(path);
    remote = `import { extendScheduleRemote } from './mobile-schedule-v1/remote.mjs';\n${remote}`;
    remote = once(remote, 'createTypertRemoteInfo({', 'createTypertRemoteInfo(extendScheduleRemote({');
    remote = once(remote, '}, z)', '}, z), z)');
    remote = remote.replaceAll('z.union([z.literal("active"), z.literal("inactive")])', 'z.union([z.literal("active"), z.literal("inactive"), z.literal("paused")])');
    remote = remote.replaceAll('"enum":["active","inactive"]', '"enum":["active","inactive","paused"]');
    remote = remote.replaceAll("readonly status: 'active' | 'inactive';", "readonly status: 'active' | 'inactive' | 'paused';");
    if (path === 'lib/typert.host.js') {
      const members = [
        { kind: 'method', name: 'capabilities', signature: "@Remote('capabilities') capabilities(): ScheduleExtensionCapabilities" },
        ...['pause', 'resume'].map((name) => ({ kind: 'method', name, signature: `@Remote('${name}') ${name}(request: ScheduleControlRequest, signal?: AbortSignal): Promise<ScheduleControlResult>` })),
        { kind: 'method', name: 'run', signature: "@Remote('run') run(request: ScheduleRunRequest, signal?: AbortSignal): Promise<ScheduleRunResult>" },
      ];
      remote = once(remote, '"members": [', `"members": [${members.map((member) => JSON.stringify(member)).join(',')},`);
      const declaration = await readFile(new URL('./contract.d.ts', import.meta.url), 'utf8');
      const typeDeclarations = declaration.split(/(?=export (?:type|interface) )/).filter((part) => part.startsWith('export ')).map((part) => ({
        name: /^export (?:type|interface) (\w+)/.exec(part)[1], declaration: part.trim(),
      }));
      remote = once(remote, '"types": [', `"types": [${typeDeclarations.map((entry) => JSON.stringify(entry)).join(',')},`);
      remote = remote.replaceAll('export interface ScheduleDeleteRequest extends ScheduleListRequest {\\n', 'export interface ScheduleDeleteRequest extends ScheduleListRequest {\\n    readonly expected?: ScheduleRecord;\\n    readonly expectedStatus?: ScheduleStatus;\\n');
      remote = remote.replaceAll("readonly code: 'schedule_not_found'; }", "readonly code: 'schedule_not_found' | 'schedule_conflict'; }");
    }
    files.set(path, remote);
  }
  let clientTypes = files.get('lib/typert.remote-client.d.ts');
  const extensionTypes = 'ScheduleExtensionCapabilities, ScheduleControlRequest, ScheduleControlResult, ScheduleRunRequest, ScheduleRunResult';
  clientTypes = `import type { ${extensionTypes} } from '@deepseek-ai/dsh-schedule/client';\n${clientTypes}`;
  const remoteSignatures = [
    ['capabilities', '()', 'ScheduleExtensionCapabilities', '{}'],
    ['pause', '(request: ScheduleControlRequest, signal?: AbortSignal)', 'ScheduleControlResult', '{ readonly request: ScheduleControlRequest }'],
    ['resume', '(request: ScheduleControlRequest, signal?: AbortSignal)', 'ScheduleControlResult', '{ readonly request: ScheduleControlRequest }'],
    ['run', '(request: ScheduleRunRequest, signal?: AbortSignal)', 'ScheduleRunResult', '{ readonly request: ScheduleRunRequest }'],
  ];
  clientTypes = once(clientTypes, 'interface TypertRemoteNamespace$7363686564756c65 {', `interface TypertRemoteNamespace$7363686564756c65 {\n${remoteSignatures.map(([name, input, result]) => `    ${name}: ${input} => Promise<RemoteResult<${result}>>`).join('\n')}`);
  clientTypes = once(clientTypes, 'interface TypertRemoteMap {', `interface TypertRemoteMap {\n${remoteSignatures.map(([name, input, result]) => `    'schedule/${name}': ${input} => Promise<RemoteResult<${result}>>`).join('\n')}`);
  clientTypes = once(clientTypes, 'export declare const TYPERT_REMOTE: TypertRemoteInfo<{', `export declare const TYPERT_REMOTE: TypertRemoteInfo<{\n${remoteSignatures.map(([name, , result, input]) => `  readonly 'schedule/${name}': TypertRemoteMethod<${input}, ${result}>`).join('\n')}`);
  files.set('lib/typert.remote-client.d.ts', clientTypes);
  let types = files.get('lib/types/types.d.ts');
  types = once(types, "readonly status: 'active' | 'inactive';", "readonly status: 'active' | 'inactive' | 'paused';");
  types = once(types, "    readonly code: 'schedule_not_found';", "    readonly code: 'schedule_not_found' | 'schedule_conflict';");
  types = once(types, 'export interface ScheduleDeleteRequest extends ScheduleListRequest {', `export interface ScheduleDeleteRequest extends ScheduleListRequest {
    /** Extension v1: optional for old native clients; mobile callers supply both. */
    readonly expected?: ScheduleRecord;
    readonly expectedStatus?: ScheduleStatus;`);
  files.set('lib/types/types.d.ts', `${types}\n${await readFile(new URL('./contract.d.ts', import.meta.url), 'utf8')}`);
  let indexTypes = files.get('lib/types/index.d.ts');
  indexTypes = `import type { ScheduleExtensionCapabilities, ScheduleControlRequest, ScheduleControlResult, ScheduleRunRequest, ScheduleRunResult } from './types.ts';\n${indexTypes}`;
  indexTypes = once(indexTypes, 'export declare class ScheduleService extends TypertRemoteService {', `export declare class ScheduleService extends TypertRemoteService {
    capabilities(): ScheduleExtensionCapabilities;
    pause(request: ScheduleControlRequest, signal?: AbortSignal): Promise<ScheduleControlResult>;
    resume(request: ScheduleControlRequest, signal?: AbortSignal): Promise<ScheduleControlResult>;
    run(request: ScheduleRunRequest, signal?: AbortSignal): Promise<ScheduleRunResult>;`);
  files.set('lib/types/index.d.ts', indexTypes);
  let storageTypes = files.get('lib/types/storage.d.ts');
  storageTypes = once(storageTypes, '        inactive: "inactive";', '        inactive: "inactive";\n        paused: "paused";');
  storageTypes = once(storageTypes, '    lastDelivery: z.ZodOptional', "    runRequests: z.ZodOptional<z.ZodType<import('./types.ts').ScheduleRunLedgerEntry[]>>;\n    lastDelivery: z.ZodOptional");
  storageTypes = once(storageTypes, '            status: "active" | "inactive";', '            status: "active" | "inactive" | "paused";\n            runRequests?: import(\'./types.ts\').ScheduleRunLedgerEntry[];');
  files.set('lib/types/storage.d.ts', storageTypes);
  for (const asset of ['runtime.mjs', 'remote.mjs']) {
    files.set(`lib/mobile-schedule-v1/${asset}`, await readFile(new URL(`./${asset}`, import.meta.url), 'utf8'));
  }
  return files;
}
