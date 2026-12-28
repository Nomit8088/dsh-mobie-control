import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { BridgeError } from '@dsh-mobile/protocol';
import { supportedDsh } from "./host-version.js";
import { stableDomainId } from "./physical-domain.js";
import { personalHistoryDigest, personalReservation } from "./personal-transition.js";
import { scanDomainCatalog } from "./platform-domain-catalog.js";
import { FixedOwnerDomain } from "./platform-fixed-owner.js";
import { inspectNativeHistory, serviceName } from "./platform-provider.js";
function deny() { throw new BridgeError('permission/denied', 'personal history ownership unavailable'); }
function physical(path, file = false) {
    if (!isAbsolute(path) || realpathSync.native(path) !== path)
        deny();
    const st = lstatSync(path, { bigint: true });
    if (!st.ino || (file ? !st.isFile() || st.nlink !== 1n : !st.isDirectory()))
        deny();
    return st;
}
function rejectManaged({ reader, config, active }) {
    if (active?.() === false || config.platformId !== undefined || config.platformOrigin !== undefined
        || config.platformProviderEnabled || config.platformHistoryRoot !== undefined || config.personalBot
        || config.botDshTailnetHost !== undefined || config.knowledgeRepositories?.length || config.platformSkillRoot !== undefined
        || config.platformSkillLibrary?.enabled || config.platformSkillEditEnabled || config.platformEnvironmentFile !== undefined
        || config.platformEnvironmentSetupPreview || config.platformTaskDiscoveryEnabled || config.platformTaskWritesEnabled
        || config.platformTaskExportsEnabled || config.platformPushEnabled || Object.keys(config.platformNasRoots ?? {}).length
        || reader.get(serviceName) !== undefined || reader.reflect?._getImpl(serviceName, false) !== undefined)
        deny();
}
function checkState(dir) {
    // Treat even interrupted writes, empty or corrupt authority files and old unclassified identities as evidence.
    if (readdirSync(dir).some(name => /^(?:platform-|bridge-state\.|task-host\.|knowledge-host\.|dispatch-)/i.test(name)))
        deny();
}
/** Only the launched profile's single, already mounted RC1 JSONL directory is eligible. No session handles or claims. */
export async function bindPersonalDomain(options) {
    try {
        rejectManaged(options);
        const { reader, dataDir } = options;
        const profile = reader.get('profileContext');
        const { home, dir, name, installAnchor, runtimeVersion } = profile;
        const profiles = join(home, 'profiles');
        const root = join(home, 'sessions');
        const defaultData = join(home, 'mobile-bridge');
        if (!name || /[\\/]/.test(name) || name === '.' || name === '..' || name === 'node_modules' || dir !== join(profiles, name)
            || (runtimeVersion !== undefined && runtimeVersion !== supportedDsh))
            deny();
        const anchor = physical(installAnchor, true);
        const domainId = () => personalHistoryDigest(profile);
        const digest = domainId();
        const stateId = stableDomainId(physical(dataDir));
        const reservation = personalReservation(profile, dataDir, digest);
        const ownership = new FixedOwnerDomain(root);
        const history = await inspectNativeHistory(reader, root, installAnchor);
        let valid = true;
        const recheck = () => {
            try {
                if (!valid)
                    deny();
                rejectManaged(options);
                reservation.recheck();
                const current = physical(installAnchor, true);
                if (reader.get('profileContext') !== profile || profile.installAnchor !== installAnchor || profile.home !== home
                    || profile.name !== name || profile.dir !== dir || profile.runtimeVersion !== runtimeVersion
                    || current.ino !== anchor.ino || current.dev !== anchor.dev || current.ctimeNs !== anchor.ctimeNs
                    || domainId() !== digest
                    || stableDomainId(physical(dataDir)) !== stateId || ownership.read() !== undefined)
                    deny();
                // The shipped JSONL root is home-wide. Other profiles can point at these same logs.
                for (const entry of readdirSync(profiles, { withFileTypes: true })) {
                    if (entry.name === name)
                        continue;
                    const other = join(profiles, entry.name);
                    if (!entry.isDirectory() || realpathSync.native(other) !== other || readdirSync(other).length)
                        deny();
                }
                checkState(dataDir);
                if (dataDir !== defaultData && lstatSync(defaultData, { throwIfNoEntry: false })) {
                    physical(defaultData);
                    checkState(defaultData);
                }
                history.recheck();
            }
            catch {
                valid = false;
                deny();
            }
        };
        const sessionId = (id, path) => stableDomainId(physical(path, true), [digest, id, path]);
        const inventory = async () => {
            recheck();
            const entries = new Map();
            const catalog = await scanDomainCatalog(root, async () => {
                recheck();
                const rows = await history.list();
                recheck();
                // RC1 reports pending, unmaterialized sessions without a location. They cannot receive a durable grant.
                const materialized = rows.filter(row => row.location !== undefined || row.formatStatus !== undefined);
                for (const row of materialized) {
                    const path = row.location?.path;
                    if (row.formatStatus !== 'current' || row.location?.kind !== 'jsonl' || !path)
                        deny();
                    entries.set(row.header.id, { path, identity: sessionId(row.header.id, path) });
                }
                return materialized;
            });
            recheck();
            if (catalog.issues.length)
                deny();
            return entries;
        };
        const listed = await inventory();
        const recheckSession = (id, identity) => {
            try {
                recheck();
                const expected = listed.get(id);
                if (!expected || identity !== expected.identity || sessionId(id, expected.path) !== identity)
                    deny();
            }
            catch {
                deny();
            }
        };
        return Object.freeze({ digest, recheck, recheckSession, reserve(identity) {
                recheck();
                reservation.reserve(identity);
                recheck();
            }, async checkSession(id) {
                try {
                    recheck();
                    const prior = listed.get(id);
                    if (prior)
                        recheckSession(id, prior.identity);
                    const row = await history.stat(id);
                    recheck();
                    if (row?.header.id !== id || row.formatStatus !== 'current' || row.location?.kind !== 'jsonl')
                        deny();
                    // A newly created session must join a verified inventory. Never refresh an existing grant onto a replacement.
                    if (!prior) {
                        const fresh = (await inventory()).get(id);
                        if (!fresh)
                            deny();
                        if (!listed.has(id))
                            listed.set(id, fresh);
                    }
                    const expected = listed.get(id);
                    if (!expected || row.location.path !== expected.path)
                        deny();
                    recheckSession(id, expected.identity);
                    return expected.identity;
                }
                catch {
                    deny();
                }
            } });
    }
    catch {
        deny();
    }
}
