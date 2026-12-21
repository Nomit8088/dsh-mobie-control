import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { CAP_UPGRADE_OBSERVATION } from '@dsh-mobile/protocol';
import { BRIDGE_VERSION } from "./types.js";
import { hasLocalSetupLock } from "./environment-setup-journal.js";
/** Digest the installed package tree once at module load. It is not the registry tarball hash. */
export function bridgePackageReference(root) {
    try {
        const hash = createHash('sha256');
        const add = (relative) => {
            const path = join(root, relative);
            const stat = lstatSync(path);
            if (!stat.isFile())
                throw new Error('invalid package file');
            const bytes = readFileSync(path);
            hash.update(relative).update('\0').update(String(bytes.length)).update('\0').update(bytes);
            return bytes;
        };
        const pkg = JSON.parse(add('package.json').toString('utf8'));
        if (pkg.name !== '@dsh-mobile/bridge' || pkg.version !== BRIDGE_VERSION || pkg.main !== './lib/index.js')
            return null;
        add('cordis.patch.yml');
        const collect = (dir, paths) => {
            const base = join(root, dir);
            if (!lstatSync(base).isDirectory())
                throw new Error('invalid package directory');
            for (const entry of readdirSync(base, { withFileTypes: true })) {
                const path = `${dir}/${entry.name}`;
                if (entry.isDirectory())
                    collect(path, paths);
                else
                    paths.push(path);
            }
        };
        const files = [];
        collect('client', files);
        collect('lib', files);
        if (!files.includes('client/index.js') || !files.includes('lib/index.js'))
            return null;
        for (const file of files.sort())
            add(file);
        return `sha256:${hash.digest('hex')}`;
    }
    catch {
        return null;
    }
}
const actualReference = basename(import.meta.dirname) === 'lib' ? bridgePackageReference(dirname(import.meta.dirname)) : null;
export function bridgeObservation(input) {
    const reasons = new Set();
    if (input.mobile)
        reasons.add('mobile-v3');
    if (input.bot)
        reasons.add('bot-v1');
    if (input.task)
        reasons.add('bot-v2');
    for (const item of input.pending)
        reasons.add(item.kind);
    if (hasLocalSetupLock())
        reasons.add('environment-lock');
    let unknown = !input.ownerReady || input.setupPreview;
    try {
        const claims = input.claims();
        if (claims)
            reasons.add('resource-claim');
        if (claims === undefined)
            unknown = true;
    }
    catch {
        unknown = true;
    }
    try {
        const agents = input.agents();
        if (!Array.isArray(agents))
            unknown = true;
        else
            for (const agent of agents) {
                if (agent.status === 'running' || agent.inbox?.nextStep?.length || agent.inbox?.nextTurn?.length)
                    reasons.add('agent');
                else if (agent.status !== 'idle' || !Array.isArray(agent.inbox?.nextStep) || !Array.isArray(agent.inbox?.nextTurn))
                    unknown = true;
            }
    }
    catch {
        unknown = true;
    }
    return {
        capability: CAP_UPGRADE_OBSERVATION, actualReference, protocol: 'mobile/v3', databaseVersion: null,
        capabilities: [...new Set(input.capabilities)], upgradeCapabilities: [],
        health: input.health === 'healthy' && !input.ownerReady ? 'degraded' : input.health,
        busy: reasons.size ? true : unknown ? null : false, busyReasons: [...reasons],
    };
}
