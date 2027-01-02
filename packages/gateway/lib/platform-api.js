import { ENVIRONMENT_HEADER, CAP_ENVIRONMENTS_V1, ENVIRONMENT_PATHS as envPaths, parseEnvironmentRequest } from '@dsh-mobile/protocol';
import { PlatformEnvironments, environmentReceiptPath, setupReceiptPath } from "./platform-environments.js";
import { CONTROL_STREAM_HEADER, CONTROL_STREAM_HELLO, CONTROL_STREAM_PATH, CONTROL_STREAM_VERSION } from '@dsh-mobile/protocol';
import { CAP_ENVIRONMENT_SETUP_V1, ENVIRONMENT_SETUP_HEADER, ENVIRONMENT_SETUP_PATHS as setupPaths, parseEnvironmentSetupRequest } from '@dsh-mobile/protocol';
import { PlatformEnvironmentSetup } from "./platform-environment-setup.js";
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { APP_EVENTS_CAPABILITY, APP_EVENTS_CAPABILITY_HEADER, PRIVATE_APPROVAL_HEADER, APP_EVENT_STREAM_PATH, BOT_CONTROL_MAX_WAIT_MS, BOT_NODE_IDENTITY_HEADER, BOT_NODE_POLL_HEADER, BOT_NODE_PROOF_HEADER, BOT_TAILNET_HEADER, BOT_TAILNET_VERSION, PLATFORM_BOT_NODE_OBSERVATION_PATH, PLATFORM_BOT_NODE_REVIEW_STATUS_PATH, PLATFORM_BRIDGE_OBSERVATION_PATH, PLATFORM_APP_BOTS_PATH, PLATFORM_APP_BOT_PUSH_PREFERENCES_PATH, PLATFORM_APP_BOT_PUSH_RESOLVE_PATH, PLATFORM_APP_BOT_PUSH_STATUS_PATH, PLATFORM_APP_BOT_GROUP_PUSH_PREFERENCES_PATH, PLATFORM_APP_BOT_GROUP_PUSH_STATUS_PATH, PLATFORM_BOT_CONNECT_PATH, PLATFORM_BOT_NODE_CHALLENGES_PATH, PLATFORM_BOT_NODE_CONTROL_ACKS_PATH, PLATFORM_BOT_NODE_CONTROL_PATH, PLATFORM_BOT_NODE_PUSH_EVENTS_PATH, PLATFORM_BOT_NODE_GROUP_PUSH_EVENTS_PATH, PLATFORM_BOT_NODE_REGISTER_PATH, PLATFORM_BOT_NODE_REPORT_PATH, PLATFORM_BOT_NODE_USAGE_PATH, PLATFORM_TRUST_KEYS_PATH, PLATFORM_APP_PERSONAL_BOTS_PATH, PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH, PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH, PLATFORM_APP_BOT_GROUPS_PATH, PLATFORM_BOT_GROUP_CONNECT_PATH, parseBotSharedGroupConnectRequest, PLATFORM_APP_BOT_DSH_HOSTS_PATH, PLATFORM_APP_BOT_DSH_GRANTS_PATH, PLATFORM_BOT_NODE_DSH_LEASES_PATH, PLATFORM_BOT_NODE_DSH_CONFIG_LEASES_PATH, parseBotDshConfigLeaseRequest, PLATFORM_APP_BOT_SPACES_LIST_PATH, PLATFORM_APP_BOT_SPACES_POLICY_PATH, PLATFORM_SPACES_POLICY_PATH, parsePlatformBotSpaceListRequest, parsePlatformBotSpacePolicyRequest, PLATFORM_BOT_NODE_TASK_DIRECTORY_PATH, PLATFORM_BOT_NODE_TASK_LEASES_PATH, isBotTaskCapabilities, parseBotTaskEndpoint, parseBotTaskDirectoryRequest, parseBotTaskLeaseRequest, parseBotDshEndpoint, parseBotDshGrantRequest, parseBotDshLeaseRequest, parseBotPersonalMutation, parseBotPersonalNodeSyncRequest, botCanonicalJson, isBotNodeId, isPlatformBase64url, parseBotConnectRequest, parseBotNodeChallengeRequest, parseBotNodeControlPollRequest, parseBotNodeHttpSignedProof, parseBotPushEventRequest, parseBotPushPreferencesRequest, parseBotPushResolveRequest, parseBotPushStatusRequest, parseBotGroupPushEventRequest, parseBotGroupPushPreferencesRequest, parseBotGroupPushStatusRequest, parseBotTaskPushCapabilitiesRequest, parsePlatformSessionInventoryReport, parsePlatformSigned, parsePlatformTimeRequest, parseOverlayEnrollRequest, parseOverlayNodeRequest, parsePlatformAppVersionReport, parseSessionShareAuthorizationRequest, platformCanonicalJson, platformShareTargetBytes, PLATFORM_OVERLAY_ENROLL_PATH as enrollPath, PLATFORM_OVERLAY_NODES_PATH as nodePath, PLATFORM_APP_VERSION_REPORT_PATH, PLATFORM_BRIDGE_SESSION_REPORTS_PATH, PLATFORM_BUSINESS_BINDINGS_PATH, PLATFORM_BUSINESS_CONNECT_PATH, PLATFORM_INSTANCE_PRESENCE_HEADER, PLATFORM_INSTANCE_PRESENCE_VERSION, PLATFORM_IROH_ENDPOINTS_PATH, isIrohDirectAddr, isIrohEndpointId, isIrohRelayUrl, parsePlatformBusinessBinding, PLATFORM_APP_PROFILE_PATH, PLATFORM_APP_PROFILE_NAME_PATH, PLATFORM_APP_PROFILE_PASSWORD_PATH, PLATFORM_APP_PROFILE_AVATAR_PATH, PLATFORM_APP_ACCOUNT_AVATAR_PATH, PLATFORM_SHARE_AUTHORIZATIONS_PATH, PLATFORM_SHARE_RECEIPT_LIFETIME_MS, PLATFORM_NAS_REPORT_PATH, PLATFORM_NAS_AUTHORIZE_PATH, parseNasAuthorization, parseNasReport, PLATFORM_APP_PUSH_CHANNEL_PATH, PLATFORM_APP_PUSH_PREFERENCES_PATH, PLATFORM_APP_PUSH_RESOLVE_PATH, PLATFORM_APP_PUSH_STATUS_PATH, PLATFORM_APP_PUSH_WEBHOOKS_PATH, PLATFORM_APP_PUSH_WEBHOOK_DELETE_PATH, PLATFORM_APP_PUSH_WEBHOOK_SAVE_PATH, PLATFORM_APP_PUSH_WEBHOOK_TEST_PATH, PLATFORM_BRIDGE_PUSH_EVENTS_PATH, PLATFORM_BRIDGE_PUSH_RECIPIENTS_PATH, PLATFORM_PUSH_CAPABILITIES_PATH, PLATFORM_PUSH_CAPABILITIES_VERSION, PLATFORM_PUSH_CAPABILITIES_VERSION_HEADER, parsePushChannelRequest, parsePushPreferencesRequest, parsePushResolveRequest, parsePushStatusRequest, parsePushEventRequest, parsePushRecipientsRequest, parseWebhookDeleteRequest, parseWebhookSaveRequest, parseWebhookTestRequest, CAP_RESOURCES_V1, CAP_SKILL_LIBRARY_V1, SKILL_LIBRARY_HEADER, parseSkillRequest, skillMethodForPath, } from '@dsh-mobile/protocol';
/** Unauthenticated trust health for external monitors. */
export const PLATFORM_TRUST_HEALTH_PATH = '/healthz/trust';
import { PlatformOverlay, overlayView } from "./platform-overlay.js";
import { PlatformIrohRegistry } from "./platform-iroh.js";
import { PlatformAuth } from "./platform-auth.js";
import { PlatformBots, PlatformBotProofs } from "./platform-bots.js";
import { appBotGroupPaths } from "./platform-bot-groups.js";
import { PlatformBotPush } from "./platform-bot-push.js";
import { PlatformControl } from "./platform-control.js";
import { validEndpoint } from "./platform-fixed-domain.js";
import { PlatformHttpError, platformId, requirePlatform, sha256 } from "./platform-common.js";
import { ed25519Fingerprint, PlatformSigning } from "./platform-signing.js";
import { PlatformProofs } from "./platform-proof.js";
import { PlatformUpgradeLedger } from "./platform-upgrade-ledger.js";
import { handleUpgradeAgent } from "./platform-upgrade-agent.js";
import { accountCheck, checkCsrf, deviceIdCheck, emptyBody, encodedHeader, exact, exactWithOptional, fingerprintCheck, header, hostIdCheck, integerCheck, jsonBody, jsonResponse, literal, nullable, operationIdCheck, parseCanonical, positiveCheck, publicKeyCheck, readBytes, registrationCheck, roleCheck, textCheck, tokenCheck } from "./platform-http-wire.js";
import { PlatformWeb, platformWebSession } from "./platform-web.js";
import { PlatformSkillUploads } from "./platform-skill-uploads.js";
import { PlatformReleaseWeb } from "./platform-release-web.js";
import { PlatformVersionInventory } from "./platform-version.js";
import { PlatformResources } from "./platform-resources.js";
import { PlatformNas } from "./platform-nas.js";
import { PlatformPush } from "./platform-push.js";
const resourceReport = '/api/v1/bridge/resources/report';
const resourcePoll = '/api/v1/bridge/resources/poll';
const resourceAck = '/api/v1/bridge/resources/ack';
const skillHeader = 'x-cetus-resources';
const skillMethods = ['begin', 'upload', 'candidate', 'status', 'list', 'diff', 'preview', 'review', 'configure', 'plan', 'download', 'report',
    'fork', 'rollback', 'remove', 'restore', 'track', 'kind', 'inventory', 'health'];
const libraryPath = (method) => `/api/v1/bridge/resources/skills/library/${method}`;
/** Served only in personal library mode. Off, they are unknown paths, for challenges as well. */
const libraryOnlyPaths = new Set([...['list', 'diff', 'preview', 'review', 'rollback', 'remove', 'restore', 'kind', 'status', 'health'].map(libraryPath),
    '/api/v1/app/resources/skills/kind', '/api/v1/admin/resources/skills/kind', '/api/v1/bot-nodes/resources/skills/inventory']);
function skillHeaders(req, res, proof) {
    requirePlatform(header(req, skillHeader) === CAP_RESOURCES_V1 && header(req, BOT_NODE_POLL_HEADER) === undefined
        && header(req, 'x-platform-poll') === undefined);
    if (proof !== 'node')
        requirePlatform(header(req, BOT_NODE_PROOF_HEADER) === undefined && header(req, BOT_NODE_IDENTITY_HEADER) === undefined);
    if (proof !== 'platform')
        requirePlatform(header(req, 'x-platform-proof') === undefined && header(req, 'x-platform-identity') === undefined);
    res.setHeader(skillHeader, CAP_RESOURCES_V1);
}
function environmentHeaders(req, res, proof) {
    requirePlatform(header(req, ENVIRONMENT_HEADER) === CAP_ENVIRONMENTS_V1 && header(req, skillHeader) === undefined
        && header(req, SKILL_LIBRARY_HEADER) === undefined && header(req, BOT_NODE_POLL_HEADER) === undefined && header(req, 'x-platform-poll') === undefined);
    if (proof !== 'node')
        requirePlatform(header(req, BOT_NODE_PROOF_HEADER) === undefined && header(req, BOT_NODE_IDENTITY_HEADER) === undefined);
    if (proof !== 'platform')
        requirePlatform(header(req, 'x-platform-proof') === undefined && header(req, 'x-platform-identity') === undefined);
    res.setHeader(ENVIRONMENT_HEADER, CAP_ENVIRONMENTS_V1);
}
/** Same rules as environments, on its own capability. Every later response, rejections included, carries the echo. */
function setupHeaders(req, res, proof) {
    requirePlatform(header(req, ENVIRONMENT_SETUP_HEADER) === CAP_ENVIRONMENT_SETUP_V1 && header(req, ENVIRONMENT_HEADER) === undefined
        && header(req, skillHeader) === undefined && header(req, SKILL_LIBRARY_HEADER) === undefined && header(req, BOT_NODE_POLL_HEADER) === undefined
        && header(req, 'x-platform-poll') === undefined && header(req, BOT_NODE_PROOF_HEADER) === undefined && header(req, BOT_NODE_IDENTITY_HEADER) === undefined);
    if (proof !== 'platform')
        requirePlatform(header(req, 'x-platform-proof') === undefined && header(req, 'x-platform-identity') === undefined);
    res.setHeader(ENVIRONMENT_SETUP_HEADER, CAP_ENVIRONMENT_SETUP_V1);
}
const setupMethods = { [setupPaths.prepare]: 'prepare', [setupPaths.apply]: 'apply', [setupPaths.status]: 'status', [setupPaths.cancel]: 'cancel', [setupPaths.resume]: 'resume', [setupPaths.attest]: 'attest', [setupReceiptPath]: 'receipt' };
const receiptFields = { operationId: (v) => typeof v === 'string' && /^op_[a-f0-9]{32}$/.test(v), digest: fingerprintCheck };
const isSetupHostPath = (path) => path === setupPaths.plan || path === setupPaths.report || path === setupPaths.evidence;
const proofRoutes = {
    [envPaths.plan]: ['host-control', 'POST', true],
    [envPaths.report]: ['host-control', 'POST', true],
    [setupPaths.plan]: ['host-control', 'POST', true],
    [setupPaths.evidence]: ['host-control', 'POST', true],
    [setupPaths.report]: ['host-control', 'POST', true],
    '/api/v1/bridge/resources/skills/begin': ['host-control', 'POST', true],
    '/api/v1/bridge/resources/skills/upload': ['host-control', 'POST', true],
    '/api/v1/bridge/resources/skills/candidate': ['host-control', 'POST', true],
    '/api/v1/bridge/resources/skills/plan': ['host-control', 'POST', true],
    '/api/v1/bridge/resources/skills/download': ['host-control', 'POST', true],
    '/api/v1/bridge/resources/skills/report': ['host-control', 'POST', true],
    '/api/v1/bridge/resources/skills/status': ['host-control', 'POST', true],
    '/api/v1/app/resources/skills/begin': ['app-register', 'POST', false],
    '/api/v1/app/resources/skills/upload': ['app-register', 'POST', false],
    '/api/v1/app/resources/skills/candidate': ['app-register', 'POST', false],
    '/api/v1/app/resources/skills/list': ['app-register', 'POST', false],
    '/api/v1/app/resources/skills/diff': ['app-register', 'POST', false],
    '/api/v1/app/resources/skills/preview': ['app-register', 'POST', false],
    '/api/v1/app/resources/skills/review': ['app-register', 'POST', false],
    '/api/v1/app/resources/skills/configure': ['app-register', 'POST', false],
    '/api/v1/app/resources/skills/status': ['app-register', 'POST', false],
    '/api/v1/app/resources/skills/fork': ['app-register', 'POST', false],
    '/api/v1/app/resources/skills/rollback': ['app-register', 'POST', false],
    '/api/v1/app/resources/skills/remove': ['app-register', 'POST', false],
    '/api/v1/app/resources/skills/restore': ['app-register', 'POST', false],
    '/api/v1/app/resources/skills/track': ['app-register', 'POST', false],
    '/api/v1/app/resources/skills/kind': ['app-register', 'POST', false],
    '/api/v1/bridge/resources/skills/library/list': ['host-control', 'POST', true],
    '/api/v1/bridge/resources/skills/library/diff': ['host-control', 'POST', true],
    '/api/v1/bridge/resources/skills/library/preview': ['host-control', 'POST', true],
    '/api/v1/bridge/resources/skills/library/review': ['host-control', 'POST', true],
    '/api/v1/bridge/resources/skills/library/rollback': ['host-control', 'POST', true],
    '/api/v1/bridge/resources/skills/library/remove': ['host-control', 'POST', true],
    '/api/v1/bridge/resources/skills/library/restore': ['host-control', 'POST', true],
    '/api/v1/bridge/resources/skills/library/kind': ['host-control', 'POST', true],
    '/api/v1/bridge/resources/skills/library/status': ['host-control', 'POST', true],
    '/api/v1/bridge/resources/skills/library/health': ['host-control', 'POST', true],
    [enrollPath]: ['app-register', 'POST', false],
    [nodePath]: ['app-register', 'POST', false],
    [resourceReport]: ['host-control', 'POST', true],
    [resourcePoll]: ['host-control', 'POST', true],
    [resourceAck]: ['host-control-ack', 'POST', true],
    [PLATFORM_NAS_REPORT_PATH]: ['host-control', 'POST', true],
    [PLATFORM_NAS_AUTHORIZE_PATH]: ['host-control', 'POST', true],
    '/api/v1/auth/login': ['app-login', 'POST', false],
    '/api/v1/auth/refresh': ['app-refresh', 'POST', false],
    '/api/v1/auth/logout': ['app-refresh', 'POST', false],
    '/api/v1/registrations/phones': ['app-register', 'POST', false],
    '/api/v1/app/instances': ['app-register', 'GET', false],
    '/api/v1/app/registrations': ['app-register', 'GET', false],
    [PLATFORM_APP_BOTS_PATH]: ['app-register', 'GET', false],
    [PLATFORM_APP_BOT_DSH_HOSTS_PATH]: ['app-register', 'GET', false],
    [PLATFORM_APP_BOT_DSH_GRANTS_PATH]: ['app-register', 'POST', false],
    [PLATFORM_APP_BOT_SPACES_LIST_PATH]: ['app-register', 'POST', false],
    [PLATFORM_APP_BOT_SPACES_POLICY_PATH]: ['app-register', 'POST', false],
    [appBotGroupPaths.create]: ['app-register', 'GET', false],
    [appBotGroupPaths.update]: ['app-register', 'POST', false],
    [appBotGroupPaths.join]: ['app-register', 'POST', false],
    [appBotGroupPaths.leave]: ['app-register', 'POST', false],
    [appBotGroupPaths.dissolve]: ['app-register', 'POST', false],
    [appBotGroupPaths.remove]: ['app-register', 'POST', false],
    [appBotGroupPaths.invites]: ['app-register', 'POST', false],
    [PLATFORM_APP_PERSONAL_BOTS_PATH]: ['app-register', 'GET', false],
    [PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH]: ['app-register', 'POST', false],
    [PLATFORM_APP_PROFILE_PATH]: ['app-register', 'GET', false],
    [PLATFORM_APP_PROFILE_NAME_PATH]: ['app-register', 'POST', false],
    [PLATFORM_APP_PROFILE_PASSWORD_PATH]: ['app-register', 'POST', false],
    [PLATFORM_APP_PROFILE_AVATAR_PATH]: ['app-register', 'POST', false],
    [PLATFORM_APP_ACCOUNT_AVATAR_PATH]: ['app-register', 'POST', false],
    [PLATFORM_APP_VERSION_REPORT_PATH]: ['app-register', 'POST', false],
    [PLATFORM_APP_PUSH_CHANNEL_PATH]: ['app-register', 'POST', false],
    [PLATFORM_APP_PUSH_PREFERENCES_PATH]: ['app-register', 'POST', false],
    [PLATFORM_APP_PUSH_RESOLVE_PATH]: ['app-register', 'POST', false],
    [PLATFORM_APP_PUSH_STATUS_PATH]: ['app-register', 'POST', false],
    [PLATFORM_APP_BOT_PUSH_PREFERENCES_PATH]: ['app-register', 'POST', false],
    [PLATFORM_APP_BOT_PUSH_RESOLVE_PATH]: ['app-register', 'POST', false],
    [PLATFORM_APP_BOT_PUSH_STATUS_PATH]: ['app-register', 'POST', false],
    [PLATFORM_APP_BOT_GROUP_PUSH_PREFERENCES_PATH]: ['app-register', 'POST', false],
    [PLATFORM_APP_BOT_GROUP_PUSH_STATUS_PATH]: ['app-register', 'POST', false],
    [PLATFORM_APP_PUSH_WEBHOOKS_PATH]: ['app-register', 'GET', false],
    [PLATFORM_APP_PUSH_WEBHOOK_SAVE_PATH]: ['app-register', 'POST', false],
    [PLATFORM_APP_PUSH_WEBHOOK_DELETE_PATH]: ['app-register', 'POST', false],
    [PLATFORM_APP_PUSH_WEBHOOK_TEST_PATH]: ['app-register', 'POST', false],
    [APP_EVENT_STREAM_PATH]: ['app-register', 'GET', false],
    '/api/v1/business-leases': ['lease-request', 'POST', false],
    [PLATFORM_BUSINESS_BINDINGS_PATH]: ['lease-request', 'POST', false],
    [PLATFORM_BUSINESS_CONNECT_PATH]: ['lease-request', 'POST', false],
    [PLATFORM_IROH_ENDPOINTS_PATH]: ['app-register', 'POST', false],
    [PLATFORM_BOT_CONNECT_PATH]: ['lease-request', 'POST', false],
    [PLATFORM_BOT_GROUP_CONNECT_PATH]: ['lease-request', 'POST', false],
    '/api/v1/bridge/registrations': ['host-register', 'POST', true],
    '/api/v1/bridge/iroh-endpoint': ['host-control', 'POST', true],
    '/api/v1/bridge/control': ['host-control', 'GET', true],
    [CONTROL_STREAM_PATH]: ['host-control', 'GET', true],
    '/api/v1/bridge/control-acks': ['host-control-ack', 'POST', true],
    [PLATFORM_SHARE_AUTHORIZATIONS_PATH]: ['session-share', 'POST', true],
    [PLATFORM_BRIDGE_SESSION_REPORTS_PATH]: ['host-control', 'POST', true],
    [PLATFORM_BRIDGE_OBSERVATION_PATH]: ['host-control', 'POST', true],
    [PLATFORM_BRIDGE_PUSH_RECIPIENTS_PATH]: ['host-control', 'POST', true],
    [PLATFORM_BRIDGE_PUSH_EVENTS_PATH]: ['host-control', 'POST', true],
};
const botNodeRoutes = {
    [envPaths.nodeList]: ['bot-node-control', 'POST'],
    '/api/v1/bot-nodes/resources/skills/plan': ['bot-node-control', 'POST'],
    '/api/v1/bot-nodes/resources/skills/download': ['bot-node-control', 'POST'],
    '/api/v1/bot-nodes/resources/skills/report': ['bot-node-control', 'POST'],
    '/api/v1/bot-nodes/resources/skills/status': ['bot-node-control', 'POST'],
    '/api/v1/bot-nodes/resources/skills/inventory': ['bot-node-control', 'POST'],
    [PLATFORM_BOT_NODE_REGISTER_PATH]: ['bot-node-register', 'POST'],
    [PLATFORM_BOT_NODE_REPORT_PATH]: ['bot-node-control', 'POST'],
    [PLATFORM_BOT_NODE_REVIEW_STATUS_PATH]: ['bot-node-control', 'POST'],
    [PLATFORM_BOT_NODE_OBSERVATION_PATH]: ['bot-node-control', 'POST'],
    [PLATFORM_BOT_NODE_TASK_DIRECTORY_PATH]: ['bot-node-control', 'POST'],
    [PLATFORM_BOT_NODE_TASK_LEASES_PATH]: ['bot-node-control', 'POST'],
    [PLATFORM_BOT_NODE_DSH_LEASES_PATH]: ['bot-node-control', 'POST'],
    [PLATFORM_BOT_NODE_DSH_CONFIG_LEASES_PATH]: ['bot-node-control', 'POST'],
    [PLATFORM_BOT_NODE_USAGE_PATH]: ['bot-node-control', 'POST'],
    [PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH]: ['bot-node-control', 'POST'],
    [PLATFORM_BOT_NODE_CONTROL_PATH]: ['bot-node-control', 'GET'],
    [PLATFORM_BOT_NODE_CONTROL_ACKS_PATH]: ['bot-node-control-ack', 'POST'],
    [PLATFORM_BOT_NODE_PUSH_EVENTS_PATH]: ['bot-node-push', 'POST'],
    [PLATFORM_BOT_NODE_GROUP_PUSH_EVENTS_PATH]: ['bot-node-push', 'POST'],
};
const botNodePathCheck = (p) => typeof p === 'string' && Object.hasOwn(botNodeRoutes, p);
const pathCheck = (p) => typeof p === 'string' && Object.hasOwn(proofRoutes, p);
const jsonType = /^application\/json(?:;\s*charset=utf-8)?$/i;
const requestIdCheck = (v) => operationIdCheck(v) || isPlatformBase64url(v, 16);
const isAppPushPath = (path) => path === PLATFORM_APP_PUSH_CHANNEL_PATH || path === PLATFORM_APP_PUSH_PREFERENCES_PATH
    || path === PLATFORM_APP_PUSH_RESOLVE_PATH || path === PLATFORM_APP_PUSH_STATUS_PATH;
const isAppBotPushPath = (path) => path === PLATFORM_APP_BOT_PUSH_PREFERENCES_PATH
    || path === PLATFORM_APP_BOT_PUSH_RESOLVE_PATH || path === PLATFORM_APP_BOT_PUSH_STATUS_PATH
    || path === PLATFORM_APP_BOT_GROUP_PUSH_PREFERENCES_PATH || path === PLATFORM_APP_BOT_GROUP_PUSH_STATUS_PATH;
const isAppPersonalBotPath = (path) => path === PLATFORM_APP_PERSONAL_BOTS_PATH || path === PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH;
const isAppBotDshPath = (path) => path === PLATFORM_APP_BOT_DSH_HOSTS_PATH || path === PLATFORM_APP_BOT_DSH_GRANTS_PATH
    || path === PLATFORM_APP_BOT_SPACES_LIST_PATH || path === PLATFORM_APP_BOT_SPACES_POLICY_PATH;
const appBotGroupPathSet = new Set(Object.values(appBotGroupPaths));
const isAppBotGroupPath = (path) => appBotGroupPathSet.has(path);
const isBotConnectPath = (path) => path === PLATFORM_BOT_CONNECT_PATH || path === PLATFORM_BOT_GROUP_CONNECT_PATH;
const isAppWebhookPath = (path) => path === PLATFORM_APP_PUSH_WEBHOOKS_PATH
    || path === PLATFORM_APP_PUSH_WEBHOOK_SAVE_PATH || path === PLATFORM_APP_PUSH_WEBHOOK_DELETE_PATH
    || path === PLATFORM_APP_PUSH_WEBHOOK_TEST_PATH;
const targetFields = { deviceId: nullable(deviceIdCheck), publicKey: nullable(publicKeyCheck), hostId: nullable(hostIdCheck), registrationId: nullable(registrationCheck) };
const botNodeIdentityFields = { nodeId: isBotNodeId, publicKey: nullable(publicKeyCheck) };
function bearer(req) {
    const value = header(req, 'authorization');
    const token = value?.startsWith('Bearer ') ? value.slice(7) : undefined;
    requirePlatform(tokenCheck(token), 'auth/invalid');
    return token;
}
export class PlatformApi {
    overlay;
    iroh;
    resources;
    skillUploads;
    nas;
    proofs;
    upgrades;
    botProofs;
    web;
    versions;
    releaseWeb;
    polling = new Map();
    streams = new Map();
    controlStats = { streamOpens: 0, streamReplies: 0, httpReplies: 0, httpTakeovers: 0, lastReplyMs: 0 };
    botPolling = new Set();
    store;
    auth;
    control;
    signing;
    push;
    bots;
    botPush;
    botTailnetRoutes;
    appEvents;
    environments;
    // A rejected transaction rolls back its own audit. Record only authenticated principals and fixed error codes.
    auditSetupDenial(action, perform) {
        let principal;
        try {
            return perform(actor => { principal = actor; });
        }
        catch (error) {
            const actor = principal;
            if (actor && error instanceof PlatformHttpError)
                this.store.transaction(now => this.store.audit(now, `setup.${action}.denied`, actor, null, error.code));
            throw error;
        }
    }
    setup;
    /** Gateway switch `skillLibrary`, personal library mode. Off by default; off keeps every route and response unchanged. */
    library;
    routeCheck = (p) => pathCheck(p) && (this.library || !libraryOnlyPaths.has(p));
    botRouteCheck = (p) => botNodePathCheck(p) && (this.library || !libraryOnlyPaths.has(p));
    constructor(store, auth, control, signing, releases, overlay = new PlatformOverlay(store), push = new PlatformPush(store, control), bots = new PlatformBots(store, control, signing), botPush = new PlatformBotPush(store, control, bots, null, push.webhooks), options = {}) {
        this.environments = new PlatformEnvironments(store, signing, control);
        this.setup = new PlatformEnvironmentSetup(store, signing, control, this.environments);
        this.library = options.skillLibrary === true;
        this.botTailnetRoutes = options.botTailnetRoutes;
        this.appEvents = options.appEvents;
        this.push = push;
        this.bots = bots;
        this.botPush = botPush;
        this.overlay = overlay;
        this.iroh = new PlatformIrohRegistry(store.db, store.origin, process.env.CETUS_IROH_RELAY_URL);
        this.store = store;
        this.auth = auth;
        this.control = control;
        this.signing = signing;
        this.resources = new PlatformResources(store, control);
        this.skillUploads = new PlatformSkillUploads(store, signing, { library: this.library });
        if (this.library)
            control.skillHostApplied = (hostId, now) => this.skillUploads.syncLibraryHost(hostId, now);
        this.nas = new PlatformNas(store, control);
        this.proofs = new PlatformProofs(store);
        this.botProofs = new PlatformBotProofs(store);
        this.versions = new PlatformVersionInventory(store, control);
        this.upgrades = new PlatformUpgradeLedger(store, this.versions, releases, signing);
        this.web = new PlatformWeb(store, auth, control, this.versions, overlay, push.webhooks, bots, signing.trust, releases, this.upgrades);
        this.web.skillLibrary = this.library;
        this.releaseWeb = new PlatformReleaseWeb(store, auth, control, this.versions, releases);
    }
    identity(target, req) {
        const { path, deviceId, hostId, registrationId, publicKey } = target;
        const kind = proofRoutes[path][0];
        if (proofRoutes[path][2]) {
            requirePlatform(hostId && !deviceId && !registrationId);
            const metadataRoute = path === envPaths.plan || path === envPaths.report || isSetupHostPath(path) || skillMethodForPath('host', path) !== null || skillMethodForPath('library', path) !== null
                || path === PLATFORM_SHARE_AUTHORIZATIONS_PATH || path === PLATFORM_BRIDGE_SESSION_REPORTS_PATH || path === PLATFORM_BRIDGE_OBSERVATION_PATH
                || path === resourceReport || path === resourcePoll || path === resourceAck
                || path === PLATFORM_NAS_REPORT_PATH || path === PLATFORM_NAS_AUTHORIZE_PATH
                || path === PLATFORM_BRIDGE_PUSH_RECIPIENTS_PATH || path === PLATFORM_BRIDGE_PUSH_EVENTS_PATH
                || path === '/api/v1/bridge/iroh-endpoint';
            if (metadataRoute)
                requirePlatform(header(req, 'authorization') === undefined && header(req, 'cookie') === undefined);
            const pinned = metadataRoute ? this.control.hostShareKey(hostId) : this.control.hostKey(hostId);
            if (kind === 'host-register') {
                requirePlatform(publicKey && (!pinned || pinned.publicKey === publicKey), 'auth/invalid');
                return { issuer: hostId, publicKey, keyFingerprint: ed25519Fingerprint(publicKey), loginSessionId: null, subject: null };
            }
            requirePlatform(pinned && publicKey === null, 'auth/invalid');
            return { issuer: hostId, ...pinned, loginSessionId: null, subject: null };
        }
        if (kind === 'app-login') {
            requirePlatform(deviceId && publicKey && !hostId && !registrationId);
            return { issuer: deviceId, publicKey, keyFingerprint: ed25519Fingerprint(publicKey), loginSessionId: null, subject: null };
        }
        requirePlatform(deviceId && publicKey === null);
        if (path === PLATFORM_APP_PROFILE_PATH || path === PLATFORM_APP_PROFILE_NAME_PATH || path === PLATFORM_APP_PROFILE_PASSWORD_PATH
            || path === PLATFORM_APP_PROFILE_AVATAR_PATH || path === PLATFORM_APP_ACCOUNT_AVATAR_PATH
            || path === PLATFORM_APP_BOTS_PATH || isBotConnectPath(path) || isAppWebhookPath(path)) {
            requirePlatform(header(req, 'cookie') === undefined, 'auth/invalid');
        }
        const principal = path === '/api/v1/auth/refresh' ? this.auth.appRefreshPrincipal(bearer(req))
            : this.auth.appAccessPrincipal(bearer(req));
        requirePlatform(principal, 'auth/invalid');
        const row = this.store.db.prepare('SELECT device_id,public_key,key_fingerprint FROM platform_login_devices WHERE login_session_id=?')
            .get(principal.loginSessionId);
        requirePlatform(row?.device_id === deviceId && typeof row.public_key === 'string' && typeof row.key_fingerprint === 'string'
            && row.key_fingerprint === principal.deviceKeyFingerprint, 'auth/invalid');
        let subject = null;
        if (kind === 'lease-request') {
            if (isBotConnectPath(path)) {
                requirePlatform(hostId === null && registrationId);
                const registration = this.control.phoneKey(principal.account.accountId, registrationId);
                requirePlatform(registration?.deviceId === deviceId && registration.keyFingerprint === row.key_fingerprint, 'device/not-approved');
            }
            else {
                requirePlatform(hostId && registrationId);
                const registration = this.control.phoneKey(principal.account.accountId, registrationId);
                requirePlatform(registration?.deviceId === deviceId && registration.keyFingerprint === row.key_fingerprint, 'device/not-approved');
                subject = { accountId: principal.account.accountId, deviceId, hostId, registrationId };
            }
        }
        else if (skillMethodForPath('app', path) || isAppPushPath(path) || isAppBotPushPath(path) || isAppPersonalBotPath(path) || isAppBotDshPath(path) || isAppBotGroupPath(path) || path === APP_EVENT_STREAM_PATH || path === PLATFORM_IROH_ENDPOINTS_PATH) {
            requirePlatform(hostId === null && registrationId && header(req, 'cookie') === undefined, 'auth/invalid');
            const phone = this.control.overlayPhone(principal.account.accountId, registrationId);
            requirePlatform(phone?.deviceId === deviceId && phone.deviceKeyFingerprint === row.key_fingerprint
                && phone.status === 'enabled' && phone.approval === 'approved', 'device/not-approved');
        }
        else if (path === enrollPath || path === nodePath) {
            // Overlay calls are phone-scoped but keep the `app-register` purpose and carry no host, so a client may
            // bind its own registrationId into the proof identity (the App does). The registration itself is still
            // authorized against the caller's account in the enroll/report handler.
            requirePlatform(hostId === null);
        }
        else
            requirePlatform(hostId === null && registrationId === null);
        return { issuer: deviceId, publicKey: row.public_key, keyFingerprint: row.key_fingerprint, loginSessionId: principal.loginSessionId, subject,
            ...((skillMethodForPath('app', path) || isAppPersonalBotPath(path) || isAppBotDshPath(path) || isAppBotGroupPath(path) || path === PLATFORM_BOT_GROUP_CONNECT_PATH || path === APP_EVENT_STREAM_PATH || path === PLATFORM_IROH_ENDPOINTS_PATH)
                && registrationId ? { registrationId } : {}) };
    }
    /** The version header negotiates the response shape only. Access has already been checked. */
    botRoutes(req, response) {
        const { binding } = response;
        const tailnetRoute = this.botTailnetRoutes?.get(binding.nodeId);
        if (!tailnetRoute || binding.transport !== 'public-wss' || header(req, BOT_TAILNET_HEADER) !== BOT_TAILNET_VERSION
            || overlayView(this.store, binding.registrationId).overlayStatus !== 'enrolled')
            return response;
        requirePlatform(tailnetRoute.nodeKeyFingerprint === binding.nodeKeyFingerprint, 'trust/key-conflict');
        return { ...response, tailnetRoute };
    }
    /** Library mode echo: always on the library channel, on other skill channels when the client asked for it. */
    libraryHeader(req, res, always = false) {
        if (this.library && (always || header(req, SKILL_LIBRARY_HEADER) === CAP_SKILL_LIBRARY_V1))
            res.setHeader(SKILL_LIBRARY_HEADER, CAP_SKILL_LIBRARY_V1);
    }
    /** Native Android transport cannot read response headers, so a requested list also says so in its body. */
    libraryList(req, method, result, hostsHealthActor, reauthenticate) {
        if (method !== 'list' || !this.library || header(req, SKILL_LIBRARY_HEADER) !== CAP_SKILL_LIBRARY_V1 || !result || typeof result !== 'object') {
            return result;
        }
        const hostsHealth = hostsHealthActor ? this.skillUploads.listLibraryHostsHealth(hostsHealthActor, reauthenticate) : [];
        return { ...result, library: true, ...(hostsHealth.length ? { hostsHealth } : {}) };
    }
    signPolicy(snapshot) {
        return snapshot === null ? null : this.signing.issue({ schemaVersion: 1, purpose: 'host-policy', payload: snapshot }, { kind: 'host', hostId: snapshot.hostId }, `${snapshot.hostId}:${snapshot.policyRevision}`);
    }
    controlResult(hostId, result, now) {
        const delivery = result.ack.status === 'applied' && result.delivery.kind === 'operation'
            && result.delivery.operation.type === 'instance.mode.set'
            ? { ...result.delivery, snapshot: this.control.snapshot(hostId, result.delivery.desiredRevision) } : result.delivery;
        return { ...result, delivery: this.delivery(hostId, delivery, now) };
    }
    delivery(hostId, delivery, now) {
        const policy = delivery.snapshot;
        const snapshot = policy && policy.expiresAt <= now
            ? this.signing.cachedDelivery('host-policy', `${hostId}:${policy.policyRevision}`) : this.signPolicy(policy);
        if (delivery.kind !== 'login-revocation')
            return { ...delivery, snapshot };
        const { revocation, ...rest } = delivery;
        const cached = this.signing.cachedDelivery('login-revocation', revocation.operationId);
        return { ...rest, snapshot, revocation: cached ?? (revocation.retainUntil <= now ? null : this.signing.issue({
                schemaVersion: 1, purpose: 'login-revocation', payload: revocation,
            }, { kind: 'host', hostId }, revocation.operationId)) };
    }
    authorizeStream(req) {
        emptyBody(req);
        requirePlatform(!header(req, 'origin') && !header(req, 'cookie') && !header(req, 'authorization'));
        this.store.rate('proof:use', 600, 60_000);
        const proof = parsePlatformSigned(encodedHeader(req, 'x-platform-proof'));
        requirePlatform(proof?.purpose === 'host-proof', 'auth/invalid');
        const context = exact(encodedHeader(req, 'x-platform-identity'), targetFields);
        const path = CONTROL_STREAM_PATH;
        const bodyDigest = sha256(platformCanonicalJson(CONTROL_STREAM_HELLO));
        requirePlatform(sha256(platformCanonicalJson(encodedHeader(req, 'x-platform-poll'))) === bodyDigest);
        const identity = () => this.identity({ path, bodyDigest, ...context }, req);
        return this.proofs.consume(proof.payload.challenge.challengeId, proof, { path, method: 'GET', purpose: 'host-control', host: true, bodyDigest }, identity, identity);
    }
    attachStream(actor, close) {
        const hostId = actor.issuer;
        requirePlatform(this.streams.size < 128 && !this.streams.has(hostId) && !this.polling.has(hostId), 'rate/limited');
        this.streams.set(hostId, close);
        this.controlStats.streamOpens++;
        const live = () => this.streams.get(hostId) === close;
        return {
            detach: () => {
                if (live()) {
                    this.streams.delete(hostId);
                    this.polling.delete(hostId);
                }
            },
            read: (input) => {
                requirePlatform(live(), 'auth/invalid');
                this.store.rate(`control-stream:${hostId}`, 120, 60_000);
                const now = this.store.transaction(now => {
                    requirePlatform(this.control.hostKey(hostId)?.keyFingerprint === actor.keyFingerprint, 'auth/invalid');
                    this.versions.recordHostContact(hostId, now);
                    return now;
                });
                this.control.noteHostContact(hostId, now);
                return this.poll(live, hostId, input.afterCursor, input.reconcileOperationIds, input.waitMs, actor.keyFingerprint);
            },
        };
    }
    async poll(live, hostId, cursor, ids, wait, fingerprint) {
        requirePlatform(this.polling.size < 128 && !this.polling.has(hostId), 'rate/limited');
        const ticket = Symbol();
        this.polling.set(hostId, ticket);
        const started = performance.now();
        const deadline = started + wait;
        try {
            while (live() && this.polling.get(hostId) === ticket) {
                const response = this.store.transaction(now => {
                    const key = this.control.hostKey(hostId);
                    requirePlatform(key && (!fingerprint || key.keyFingerprint === fingerprint), 'auth/invalid');
                    const response = this.control.poll(hostId, cursor, 1, ids, revision => this.signing.cachedDelivery('host-policy', `${hostId}:${revision}`) !== null);
                    return {
                        ...response, deliveries: response.deliveries.map(d => this.delivery(hostId, d, now)),
                        reconciliation: response.reconciliation.map(result => this.controlResult(hostId, result, now)),
                    };
                });
                if (response.deliveries.length || response.reconciliation.length || response.restrictionPendingRevision !== null
                    || performance.now() >= deadline) {
                    this.controlStats[fingerprint ? 'streamReplies' : 'httpReplies']++;
                    this.controlStats.lastReplyMs = Math.round(performance.now() - started);
                    return response;
                }
                await delay(Math.min(1_000, Math.max(1, deadline - performance.now())));
            }
            return null;
        }
        finally {
            if (this.polling.get(hostId) === ticket)
                this.polling.delete(hostId);
        }
    }
    async handle(req, res, path) {
        if (path.startsWith('/api/v1/upgrade-agents/'))
            return handleUpgradeAgent(this.store, this.upgrades, req, res, path);
        if (path === CONTROL_STREAM_PATH || path === APP_EVENT_STREAM_PATH)
            throw new PlatformHttpError('resource/not-found');
        const method = req.method;
        if (method === 'GET' && path === '/api/v1/admin/control-health') {
            emptyBody(req);
            requirePlatform(header(req, 'authorization') === undefined, 'permission/denied');
            const session = platformWebSession(req);
            requirePlatform(session, 'auth/invalid');
            const current = this.auth.webPrincipal(session.token, false);
            requirePlatform(current, 'auth/invalid');
            requirePlatform(current.account.role === 'admin', 'permission/denied');
            jsonResponse(res, 200, { ...this.controlStats, streams: this.streams.size, polling: this.polling.size });
            return;
        }
        if (path.startsWith('/api/v1/trust/'))
            requirePlatform(header(req, 'authorization') === undefined && header(req, 'cookie') === undefined);
        if (method === 'GET' && path === PLATFORM_PUSH_CAPABILITIES_PATH) {
            emptyBody(req);
            this.store.rate('trust:push', 600, 60_000);
            const v2 = header(req, PLATFORM_PUSH_CAPABILITIES_VERSION_HEADER) === PLATFORM_PUSH_CAPABILITIES_VERSION;
            const wantsAppEvents = header(req, APP_EVENTS_CAPABILITY_HEADER) === APP_EVENTS_CAPABILITY;
            const capabilities = this.push.capabilities(v2);
            if (wantsAppEvents && this.appEvents) {
                res.setHeader(APP_EVENTS_CAPABILITY_HEADER, APP_EVENTS_CAPABILITY);
                jsonResponse(res, 200, { ...capabilities, appEvents: [APP_EVENTS_CAPABILITY],
                    ...(header(req, PRIVATE_APPROVAL_HEADER) === '1' && { privateApproval: true }) });
            }
            else {
                jsonResponse(res, 200, capabilities);
            }
            return;
        }
        if (method === 'GET' && path === PLATFORM_TRUST_KEYS_PATH) {
            emptyBody(req);
            this.store.rate('trust:keys', 600, 60_000);
            jsonResponse(res, 200, this.signing.bundle());
            return;
        }
        if (method === 'GET' && path === PLATFORM_TRUST_HEALTH_PATH) {
            emptyBody(req);
            this.store.rate('trust:health', 600, 60_000);
            // Public and detail-free: no kid, path or error text; red is 503 for external monitors.
            const status = this.signing.trust.status();
            const body = { status: status.level, timeToImpactMs: Math.max(0, status.impactAt - status.now), reason: status.impactReason };
            jsonResponse(res, status.level === 'red' ? 503 : 200, body);
            return;
        }
        if (method === 'POST' && path === '/api/v1/trust/time') {
            this.store.rate('trust:time', 600, 60_000);
            const body = parsePlatformTimeRequest(await jsonBody(req));
            requirePlatform(body && body.origin === this.store.origin && (body.audience.kind !== 'platform' || body.audience.platformId === this.store.issuer));
            jsonResponse(res, 200, this.signing.time(body));
            return;
        }
        if (method === 'POST' && path === PLATFORM_BOT_NODE_CHALLENGES_PATH) {
            requirePlatform(header(req, 'authorization') === undefined && header(req, 'cookie') === undefined, 'auth/invalid');
            this.store.rate('bot:proof:issue', 600, 60_000);
            const target = parseBotNodeChallengeRequest(await jsonBody(req));
            requirePlatform(target && this.botRouteCheck(target.path));
            if (target.path === envPaths.nodeList)
                environmentHeaders(req, res);
            if (skillMethodForPath('node', target.path))
                skillHeaders(req, res);
            this.store.rate(`bot:proof:issue:${target.nodeId}`, 180, 60_000);
            const [purpose, expectedMethod] = botNodeRoutes[target.path];
            jsonResponse(res, 201, this.botProofs.create({ path: target.path, bodyDigest: target.bodyDigest, purpose, method: expectedMethod }, () => this.botNodeIdentity(target.path, target.nodeId, target.publicKey)));
            return;
        }
        if (this.botRouteCheck(path) && method === botNodeRoutes[path][1] && header(req, BOT_NODE_PROOF_HEADER) !== undefined) {
            await this.provenBotNode(req, res, path);
            return;
        }
        if (method === 'POST' && (path === envPaths.list || path === envPaths.save || path === environmentReceiptPath)) {
            environmentHeaders(req, res);
            requirePlatform(header(req, 'origin') === this.store.origin && header(req, 'authorization') === undefined, 'permission/denied');
            const session = platformWebSession(req);
            requirePlatform(session, 'auth/invalid');
            checkCsrf(session.csrf, header(req, 'x-csrf-token'));
            const body = await jsonBody(req);
            const result = this.store.transaction(now => {
                const current = this.auth.webPrincipal(session.token);
                requirePlatform(current, 'auth/invalid');
                const actor = { accountId: current.account.accountId, loginSessionId: current.loginSessionId };
                if (path === environmentReceiptPath) {
                    requirePlatform(header(req, ENVIRONMENT_SETUP_HEADER) === undefined);
                    return this.environments.receipt(actor, exact(body, { ...receiptFields, method: literal('save') }), now);
                }
                if (path === envPaths.save) {
                    const input = parseEnvironmentRequest('save', body);
                    requirePlatform(input);
                    return this.environments.save(actor, input, now);
                }
                const input = parseEnvironmentRequest('list', body);
                requirePlatform(input);
                return this.environments.list(actor, input, now);
            });
            jsonResponse(res, 200, result);
            return;
        }
        if (method === 'POST' && Object.hasOwn(setupMethods, path)) {
            setupHeaders(req, res);
            requirePlatform(header(req, 'origin') === this.store.origin && header(req, 'authorization') === undefined, 'permission/denied');
            const session = platformWebSession(req);
            requirePlatform(session, 'auth/invalid');
            checkCsrf(session.csrf, header(req, 'x-csrf-token'));
            const body = await jsonBody(req), name = setupMethods[path];
            const result = this.auditSetupDenial('attest', identify => this.store.transaction(now => {
                const current = this.auth.webPrincipal(session.token);
                requirePlatform(current, 'auth/invalid');
                const actor = { accountId: current.account.accountId, loginSessionId: current.loginSessionId };
                if (name === 'receipt') {
                    const input = exactWithOptional(body, { ...receiptFields, hostId: hostIdCheck,
                        instanceId: (v) => typeof v === 'string' && /^ei_[a-f0-9]{32}$/.test(v),
                        method: (v) => typeof v === 'string' && ['prepare', 'apply', 'cancel', 'resume', 'attest'].includes(v),
                    }, { runId: (v) => typeof v === 'string' && /^es_[a-f0-9]{32}$/.test(v) });
                    requirePlatform((input.method === 'prepare') === !input.runId);
                    return this.environments.receipt(actor, input, now);
                }
                if (name === 'prepare') {
                    const input = parseEnvironmentSetupRequest('prepare', body);
                    requirePlatform(input);
                    return this.setup.prepare(actor, input, now);
                }
                if (name === 'apply') {
                    const input = parseEnvironmentSetupRequest('apply', body);
                    requirePlatform(input);
                    return this.setup.apply(actor, input, now);
                }
                if (name === 'cancel') {
                    const input = parseEnvironmentSetupRequest('cancel', body);
                    requirePlatform(input);
                    return this.setup.cancel(actor, input, now);
                }
                if (name === 'resume') {
                    const input = parseEnvironmentSetupRequest('resume', body);
                    requirePlatform(input);
                    return this.setup.resume(actor, input, now);
                }
                if (name === 'attest') {
                    identify(actor.accountId);
                    const input = parseEnvironmentSetupRequest('attest', body);
                    requirePlatform(input);
                    return this.setup.attest(actor, input, now);
                }
                const input = parseEnvironmentSetupRequest('status', body);
                requirePlatform(input);
                return this.setup.status(actor, input, now);
            }));
            jsonResponse(res, 200, result);
            return;
        }
        if (method === 'POST' && path === PLATFORM_SPACES_POLICY_PATH) {
            // Web console / admin: same request as the App path, bound to the web session instead of a phone.
            requirePlatform(header(req, 'origin') === this.store.origin && header(req, 'authorization') === undefined, 'permission/denied');
            const session = platformWebSession(req);
            requirePlatform(session, 'auth/invalid');
            checkCsrf(session.csrf, header(req, 'x-csrf-token'));
            const input = parsePlatformBotSpacePolicyRequest(await jsonBody(req));
            requirePlatform(input && input.registrationId === undefined);
            const result = this.store.transaction(() => {
                const current = this.auth.webPrincipal(session.token);
                requirePlatform(current, 'auth/invalid');
                return this.bots.spaces.setPolicy({ accountId: current.account.accountId, console: true }, input);
            });
            jsonResponse(res, 200, result);
            return;
        }
        const adminMethod = skillMethodForPath('admin', path);
        const adminSkill = skillMethods.find(name => name === adminMethod && (this.library || !libraryOnlyPaths.has(path)));
        if (method === 'POST' && adminSkill) {
            skillHeaders(req, res);
            this.libraryHeader(req, res);
            requirePlatform(header(req, 'origin') === this.store.origin && header(req, 'authorization') === undefined, 'permission/denied');
            const session = platformWebSession(req);
            requirePlatform(session, 'auth/invalid');
            checkCsrf(session.csrf, header(req, 'x-csrf-token'));
            const input = parseSkillRequest('admin', adminSkill, await jsonBody(req));
            requirePlatform(input);
            const current = this.auth.webPrincipal(session.token);
            requirePlatform(current, 'auth/invalid');
            requirePlatform(current.account.role === 'admin', 'permission/denied');
            const actor = { accountId: current.account.accountId, loginSessionId: current.loginSessionId };
            const reauthenticate = () => {
                const live = this.auth.webPrincipal(session.token, false);
                requirePlatform(live && live.loginSessionId === actor.loginSessionId && live.account.accountId === actor.accountId, 'auth/invalid');
                requirePlatform(live.account.role === 'admin', 'permission/denied');
            };
            jsonResponse(res, 200, this.libraryList(req, adminSkill, await this.skillUploads.execute(actor, adminSkill, input, reauthenticate), actor, reauthenticate));
            return;
        }
        if (method === 'POST' && path === '/api/v1/auth/challenges') {
            this.store.rate('proof:issue:ingress', 6_600, 60_000);
            const target = exact(await jsonBody(req), { path: this.routeCheck, bodyDigest: fingerprintCheck, ...targetFields });
            const [purpose, defaultMethod, host] = proofRoutes[target.path];
            if (target.path === envPaths.plan || target.path === envPaths.report)
                environmentHeaders(req, res);
            if (isSetupHostPath(target.path))
                setupHeaders(req, res);
            if (skillMethodForPath(host ? 'host' : 'app', target.path)) {
                skillHeaders(req, res);
                this.libraryHeader(req, res);
            }
            else if (skillMethodForPath('library', target.path)) {
                skillHeaders(req, res);
                this.libraryHeader(req, res, true);
            }
            // The directory and creation share a path. Empty GET and canonical POST bodies have distinct proof digests.
            const method = target.path === PLATFORM_APP_BOT_GROUPS_PATH && target.bodyDigest !== sha256('') ? 'POST' : defaultMethod;
            const subject = target.deviceId ?? target.hostId;
            if (target.path === PLATFORM_NAS_AUTHORIZE_PATH) {
                // Bounded file windows need independent quotas so an ordinary read cannot exhaust login and control proofs.
                this.store.rate('proof:nas:issue', 6_000, 60_000);
                if (subject)
                    this.store.rate(`proof:nas:issue:${subject}`, 1_200, 60_000);
            }
            else {
                this.store.rate('proof:issue', 600, 60_000);
                if (subject)
                    this.store.rate(`proof:issue:${subject}`, 120, 60_000);
            }
            jsonResponse(res, 201, this.proofs.create({ path: target.path, bodyDigest: target.bodyDigest, purpose, method, host }, () => this.identity(target, req)));
            return;
        }
        if (this.routeCheck(path) && (method === proofRoutes[path][1] || (path === PLATFORM_APP_BOT_GROUPS_PATH && method === 'POST'))
            && header(req, 'x-platform-proof') !== undefined) {
            await this.proven(req, res, path);
            return;
        }
        if (await this.releaseWeb.handle(req, res, path) || await this.web.handle(req, res, path))
            return;
        if ((this.routeCheck(path) && (method === proofRoutes[path][1] || (path === PLATFORM_APP_BOT_GROUPS_PATH && method === 'POST')))
            || (this.botRouteCheck(path) && method === botNodeRoutes[path][1])) {
            throw new PlatformHttpError('auth/invalid');
        }
        throw new PlatformHttpError('resource/not-found');
    }
    async proven(req, res, path) {
        if (path === PLATFORM_NAS_AUTHORIZE_PATH)
            this.store.rate('proof:nas:use', 6_000, 60_000);
        else
            this.store.rate('proof:use', 600, 60_000);
        const [purpose, defaultMethod, host] = proofRoutes[path];
        const method = path === PLATFORM_APP_BOT_GROUPS_PATH && req.method === 'POST' ? 'POST' : defaultMethod;
        const proof = parsePlatformSigned(encodedHeader(req, 'x-platform-proof'));
        requirePlatform(proof?.purpose === (host ? 'host-proof' : 'app-proof'), 'auth/invalid');
        const context = exact(encodedHeader(req, 'x-platform-identity'), targetFields);
        let body;
        let bodyDigest;
        if (method === 'GET') {
            emptyBody(req);
            body = path === '/api/v1/bridge/control' ? encodedHeader(req, 'x-platform-poll') : null;
            bodyDigest = sha256(body === null ? '' : platformCanonicalJson(body));
        }
        else {
            const bytes = await readBytes(req, jsonType);
            body = parseCanonical(bytes);
            bodyDigest = sha256(bytes);
        }
        const request = { path, method, purpose, host, bodyDigest };
        const identity = () => this.identity({ path, bodyDigest, ...context }, req);
        const id = proof.payload.challenge.challengeId;
        const consume = (fn) => this.proofs.consume(id, proof, request, identity, fn);
        if (path === envPaths.plan || path === envPaths.report) {
            environmentHeaders(req, res, 'platform');
            const { result, contact } = consume(now => {
                const verified = identity();
                const actor = { hostId: verified.issuer, keyFingerprint: verified.keyFingerprint };
                if (path === envPaths.plan) {
                    const input = parseEnvironmentRequest('plan', body);
                    requirePlatform(input);
                    const contact = this.control.prepareHostContact(actor.hostId, now);
                    return { result: this.environments.plan(actor, input, now, contact.generation), contact };
                }
                const input = parseEnvironmentRequest('report', body);
                requirePlatform(input);
                return this.environments.report(actor, input, now);
            });
            contact?.commit();
            jsonResponse(res, 200, result);
            return;
        }
        if (isSetupHostPath(path)) {
            setupHeaders(req, res, 'platform');
            const { result, contact } = this.auditSetupDenial('evidence', identify => consume(now => {
                const verified = identity();
                const actor = { hostId: verified.issuer, keyFingerprint: verified.keyFingerprint };
                if (path === setupPaths.plan) {
                    const input = parseEnvironmentSetupRequest('plan', body);
                    requirePlatform(input);
                    const contact = this.control.prepareHostContact(actor.hostId, now);
                    return { result: this.setup.plan(actor, input, now, contact.generation), contact };
                }
                if (path === setupPaths.evidence) {
                    identify(actor.hostId);
                    const input = parseEnvironmentSetupRequest('evidence', body);
                    requirePlatform(input);
                    return this.setup.evidence(actor, input, now);
                }
                const input = parseEnvironmentSetupRequest('report', body);
                requirePlatform(input);
                return this.setup.report(actor, input, now);
            }));
            contact?.commit();
            jsonResponse(res, 200, result);
            return;
        }
        const libraryMethod = this.library ? skillMethodForPath('library', path) : null;
        if (libraryMethod) {
            // Personal library: the host's own proof, mapped by the service to its owner while the host authority holds.
            skillHeaders(req, res, 'platform');
            this.libraryHeader(req, res, true);
            const input = parseSkillRequest('library', libraryMethod, body);
            requirePlatform(input);
            const verified = consume(identity);
            const actor = { hostId: verified.issuer, keyFingerprint: verified.keyFingerprint, library: true };
            if (libraryMethod === 'health') {
                jsonResponse(res, 200, this.skillUploads.reportLibraryHealth(actor, input));
                return;
            }
            const reauthenticate = () => {
                const live = identity();
                requirePlatform(live.issuer === verified.issuer && live.publicKey === verified.publicKey && live.keyFingerprint === verified.keyFingerprint, 'auth/invalid');
            };
            jsonResponse(res, 200, this.libraryList(req, libraryMethod, await this.skillUploads.execute(actor, libraryMethod, input, reauthenticate)));
            return;
        }
        const channel = host ? 'host' : 'app';
        const skillMethod = skillMethodForPath(channel, path);
        if (skillMethod) {
            skillHeaders(req, res, 'platform');
            this.libraryHeader(req, res);
            const operation = skillMethods.find(name => name === skillMethod);
            requirePlatform(operation, 'resource/not-found');
            const input = parseSkillRequest(channel, operation, body);
            requirePlatform(input);
            // Consume exactly once. File I/O runs outside this transaction, with the same principal rechecked at commit.
            const { verified, actor } = consume(() => {
                const verified = identity();
                if (host)
                    return { verified, actor: { hostId: verified.issuer, keyFingerprint: verified.keyFingerprint } };
                const current = this.auth.appAccessPrincipal(bearer(req), verified.keyFingerprint);
                requirePlatform(current && current.loginSessionId === verified.loginSessionId && verified.registrationId, 'auth/invalid');
                return { verified, actor: { accountId: current.account.accountId, loginSessionId: current.loginSessionId,
                        registrationId: verified.registrationId, deviceId: verified.issuer, deviceKeyFingerprint: verified.keyFingerprint } };
            });
            const reauthenticate = () => {
                const live = identity();
                requirePlatform(live.issuer === verified.issuer && live.publicKey === verified.publicKey && live.keyFingerprint === verified.keyFingerprint
                    && live.loginSessionId === verified.loginSessionId && live.registrationId === verified.registrationId, 'auth/invalid');
            };
            const hostsHealthActor = !host && operation === 'list' ? actor : undefined;
            jsonResponse(res, 200, this.libraryList(req, operation, await this.skillUploads.execute(actor, operation, input, reauthenticate), hostsHealthActor, reauthenticate));
            return;
        }
        const pushIdentity = (registrationId) => {
            const device = identity();
            const current = this.auth.appAccessPrincipal(bearer(req), device.keyFingerprint);
            requirePlatform(current && registrationId === context.registrationId && device.loginSessionId === current.loginSessionId, 'auth/invalid');
            return { accountId: current.account.accountId, loginId: current.loginSessionId, deviceId: device.issuer,
                keyFingerprint: device.keyFingerprint, registrationId };
        };
        switch (path) {
            case PLATFORM_APP_PROFILE_PATH:
            case PLATFORM_APP_PROFILE_NAME_PATH:
            case PLATFORM_APP_PROFILE_PASSWORD_PATH:
            case PLATFORM_APP_PROFILE_AVATAR_PATH:
            case PLATFORM_APP_ACCOUNT_AVATAR_PATH: {
                const authorize = () => {
                    const current = this.auth.appAccessPrincipal(bearer(req), identity().keyFingerprint);
                    requirePlatform(current, 'auth/invalid');
                    return current;
                };
                if (path === PLATFORM_APP_PROFILE_PASSWORD_PATH) {
                    const input = exact(body, { currentPassword: textCheck, newPassword: textCheck });
                    const principal = consume(authorize);
                    await this.auth.changePassword(principal, input.currentPassword, input.newPassword, 'serve:loopback');
                    jsonResponse(res, 200, { changed: true });
                }
                else if (path === PLATFORM_APP_PROFILE_AVATAR_PATH) {
                    jsonResponse(res, 200, consume(() => this.auth.changeAvatar(authorize(), body)));
                }
                else if (path === PLATFORM_APP_ACCOUNT_AVATAR_PATH) {
                    jsonResponse(res, 200, consume(() => this.auth.readAvatar(authorize(), body, (viewerId, accountId) => this.bots.groups.sharesActiveGroup(viewerId, accountId))));
                }
                else {
                    const profile = consume(() => path === PLATFORM_APP_PROFILE_PATH ? this.auth.selfProfile(authorize())
                        : this.auth.changeDisplayName(authorize(), body));
                    jsonResponse(res, 200, profile);
                }
                return;
            }
            case PLATFORM_APP_PUSH_CHANNEL_PATH: {
                const input = parsePushChannelRequest(body);
                requirePlatform(input);
                jsonResponse(res, 200, consume(now => this.push.writeChannel(pushIdentity(input.registrationId), input, now)));
                return;
            }
            case PLATFORM_APP_PUSH_PREFERENCES_PATH: {
                const input = parsePushPreferencesRequest(body);
                requirePlatform(input);
                jsonResponse(res, 200, consume(now => this.push.writePreferences(pushIdentity(input.registrationId), input, now)));
                return;
            }
            case PLATFORM_APP_PUSH_STATUS_PATH: {
                const input = parsePushStatusRequest(body);
                requirePlatform(input);
                jsonResponse(res, 200, consume(now => this.push.status(pushIdentity(input.registrationId), input.hostId, now)));
                return;
            }
            case PLATFORM_APP_PUSH_RESOLVE_PATH: {
                const input = parsePushResolveRequest(body);
                requirePlatform(input);
                jsonResponse(res, 200, consume(now => this.push.resolve(pushIdentity(input.registrationId), input.deliveryId, now)));
                return;
            }
            case PLATFORM_APP_BOT_PUSH_PREFERENCES_PATH: {
                const input = parseBotPushPreferencesRequest(body);
                requirePlatform(input);
                jsonResponse(res, 200, consume(now => this.botPush.writePreferences(pushIdentity(input.registrationId), input, now)));
                return;
            }
            case PLATFORM_APP_BOT_PUSH_STATUS_PATH: {
                const input = parseBotPushStatusRequest(body);
                requirePlatform(input);
                jsonResponse(res, 200, consume(now => this.botPush.status(pushIdentity(input.registrationId), input.nodeId, input.botId, now, input.taskPush)));
                return;
            }
            case PLATFORM_APP_BOT_PUSH_RESOLVE_PATH: {
                const input = parseBotPushResolveRequest(body);
                requirePlatform(input);
                jsonResponse(res, 200, consume(now => this.botPush.resolve(pushIdentity(input.registrationId), input.deliveryId, now)));
                return;
            }
            case PLATFORM_APP_BOT_GROUP_PUSH_PREFERENCES_PATH: {
                const input = parseBotGroupPushPreferencesRequest(body);
                requirePlatform(input);
                jsonResponse(res, 200, consume(now => this.botPush.writeGroupPreferences(pushIdentity(input.registrationId), input, now)));
                return;
            }
            case PLATFORM_APP_BOT_GROUP_PUSH_STATUS_PATH: {
                const input = parseBotGroupPushStatusRequest(body);
                requirePlatform(input);
                jsonResponse(res, 200, consume(now => this.botPush.groupStatus(pushIdentity(input.registrationId), input.nodeId, input.groupId, input.shared, now)));
                return;
            }
            case PLATFORM_APP_PUSH_WEBHOOKS_PATH: {
                const result = consume(() => {
                    const current = this.auth.appAccessPrincipal(bearer(req), identity().keyFingerprint);
                    requirePlatform(current, 'auth/invalid');
                    return this.push.webhooks.list(current.account.accountId);
                });
                jsonResponse(res, 200, result);
                return;
            }
            case PLATFORM_APP_PUSH_WEBHOOK_SAVE_PATH: {
                const input = parseWebhookSaveRequest(body);
                requirePlatform(input);
                const result = consume(() => {
                    const current = this.auth.appAccessPrincipal(bearer(req), identity().keyFingerprint);
                    requirePlatform(current, 'auth/invalid');
                    return this.push.webhooks.save(current.account.accountId, input);
                });
                jsonResponse(res, 200, result);
                return;
            }
            case PLATFORM_APP_PUSH_WEBHOOK_DELETE_PATH: {
                const input = parseWebhookDeleteRequest(body);
                requirePlatform(input);
                const result = consume(() => {
                    const current = this.auth.appAccessPrincipal(bearer(req), identity().keyFingerprint);
                    requirePlatform(current, 'auth/invalid');
                    return this.push.webhooks.remove(current.account.accountId, input.webhookId);
                });
                jsonResponse(res, 200, result);
                return;
            }
            case PLATFORM_APP_PUSH_WEBHOOK_TEST_PATH: {
                const input = parseWebhookTestRequest(body);
                requirePlatform(input);
                const accountId = consume(() => {
                    const current = this.auth.appAccessPrincipal(bearer(req), identity().keyFingerprint);
                    requirePlatform(current, 'auth/invalid');
                    return current.account.accountId;
                });
                jsonResponse(res, 200, await this.push.webhooks.test(accountId, input.webhookId));
                return;
            }
            case PLATFORM_BRIDGE_PUSH_RECIPIENTS_PATH: {
                const input = parsePushRecipientsRequest(body);
                requirePlatform(input);
                const v2 = header(req, PLATFORM_PUSH_CAPABILITIES_VERSION_HEADER) === PLATFORM_PUSH_CAPABILITIES_VERSION;
                jsonResponse(res, 200, consume(now => this.push.recipients(identity().issuer, input.kind, now, v2)));
                return;
            }
            case PLATFORM_BRIDGE_PUSH_EVENTS_PATH: {
                const input = parsePushEventRequest(body);
                requirePlatform(input);
                jsonResponse(res, 200, consume(now => this.push.writeEvent(identity().issuer, input, now)));
                return;
            }
            case '/api/v1/auth/login': {
                const input = exact(body, { clientType: literal('app'), username: textCheck, password: textCheck });
                this.proofs.check(id, proof, request, identity);
                let verified;
                try {
                    verified = await this.auth.authenticate(input.username, input.password, 'serve:loopback');
                }
                catch (error) {
                    if (error instanceof PlatformHttpError)
                        consume(() => undefined);
                    throw error;
                }
                jsonResponse(res, 200, consume(() => {
                    const { issuer, publicKey, keyFingerprint } = identity();
                    const login = this.auth.openApp(verified, keyFingerprint);
                    this.store.db.prepare('INSERT INTO platform_login_devices VALUES (?,?,?,?)').run(login.principal.loginSessionId, issuer, publicKey, keyFingerprint);
                    return login;
                }));
                return;
            }
            case '/api/v1/auth/refresh': {
                const { requestId } = exact(body, { requestId: requestIdCheck });
                jsonResponse(res, 200, consume(() => this.auth.refreshApp(bearer(req), identity().keyFingerprint, requestId, bodyDigest)));
                return;
            }
            case '/api/v1/auth/logout': {
                exact(body, { clientType: literal('app') });
                consume(() => { const current = this.auth.appAccessPrincipal(bearer(req), identity().keyFingerprint); requirePlatform(current, 'auth/invalid'); this.auth.logout(current); });
                jsonResponse(res, 200, { revoked: true });
                return;
            }
            case '/api/v1/registrations/phones': {
                const input = exact(body, { deviceId: deviceIdCheck, publicKey: publicKeyCheck });
                jsonResponse(res, 202, consume(() => {
                    const device = identity();
                    const current = this.auth.appAccessPrincipal(bearer(req), device.keyFingerprint);
                    requirePlatform(current && input.deviceId === device.issuer && input.publicKey === device.publicKey, 'auth/invalid');
                    const registration = this.control.registerPhone(current.account.accountId, input);
                    this.versions.bindPhoneRegistration(registration);
                    return registration;
                }));
                return;
            }
            case enrollPath:
            case nodePath: {
                const input = path === nodePath ? parseOverlayNodeRequest(body) : parseOverlayEnrollRequest(body);
                requirePlatform(input);
                const authorize = () => {
                    const device = identity();
                    const current = this.auth.appAccessPrincipal(bearer(req), device.keyFingerprint);
                    requirePlatform(current && device.issuer === input.deviceId, 'auth/invalid');
                    const phone = this.control.overlayPhone(current.account.accountId, input.registrationId);
                    requirePlatform(phone && phone.deviceId === device.issuer && phone.deviceKeyFingerprint === device.keyFingerprint
                        && phone.status === 'enabled' && phone.approval === 'approved', 'device/not-approved');
                };
                consume(authorize);
                const node = path === nodePath && parseOverlayNodeRequest(body);
                jsonResponse(res, 200, node ? await this.overlay.report(node, authorize) : await this.overlay.enroll(input.registrationId, authorize));
                return;
            }
            case PLATFORM_APP_VERSION_REPORT_PATH: {
                const report = parsePlatformAppVersionReport(body);
                requirePlatform(report);
                jsonResponse(res, 200, consume(now => {
                    const device = identity();
                    const current = this.auth.appAccessPrincipal(bearer(req), device.keyFingerprint);
                    requirePlatform(current, 'auth/invalid');
                    const lastReportedAt = this.versions.recordApp({ accountId: current.account.accountId,
                        deviceId: device.issuer, keyFingerprint: device.keyFingerprint }, report, now);
                    return { lastReportedAt };
                }));
                return;
            }
            case '/api/v1/app/instances':
            case '/api/v1/app/registrations': {
                jsonResponse(res, 200, consume(now => {
                    const current = this.auth.appAccessPrincipal(bearer(req), identity().keyFingerprint);
                    requirePlatform(current, 'auth/invalid');
                    const accountId = current.account.accountId;
                    if (path === '/api/v1/app/registrations')
                        return this.control.registrations(accountId);
                    return header(req, PLATFORM_INSTANCE_PRESENCE_HEADER) === PLATFORM_INSTANCE_PRESENCE_VERSION
                        ? this.control.appComputerDirectory(accountId, now) : this.control.instances(accountId);
                }));
                return;
            }
            case PLATFORM_APP_BOTS_PATH: {
                jsonResponse(res, 200, consume(now => {
                    const current = this.auth.appAccessPrincipal(bearer(req), identity().keyFingerprint);
                    requirePlatform(current, 'auth/invalid');
                    return this.bots.appBots(current.account.accountId, now);
                }));
                return;
            }
            case PLATFORM_APP_BOT_DSH_HOSTS_PATH:
            case PLATFORM_APP_BOT_DSH_GRANTS_PATH: {
                requirePlatform(context.registrationId, 'device/not-approved');
                const registrationId = context.registrationId;
                const input = path === PLATFORM_APP_BOT_DSH_GRANTS_PATH ? parseBotDshGrantRequest(body) : null;
                requirePlatform(path === PLATFORM_APP_BOT_DSH_HOSTS_PATH || input);
                const result = consume(now => {
                    const { accountId } = pushIdentity(input?.registrationId ?? registrationId);
                    return input ? this.control.setBotDshGrant(accountId, input) : this.control.botDsh.directory(accountId, now);
                });
                jsonResponse(res, 200, result);
                return;
            }
            case PLATFORM_APP_BOT_SPACES_LIST_PATH:
            case PLATFORM_APP_BOT_SPACES_POLICY_PATH: {
                requirePlatform(context.registrationId, 'device/not-approved');
                const registrationId = context.registrationId;
                const list = path === PLATFORM_APP_BOT_SPACES_LIST_PATH ? parsePlatformBotSpaceListRequest(body) : null;
                const policy = path === PLATFORM_APP_BOT_SPACES_POLICY_PATH ? parsePlatformBotSpacePolicyRequest(body) : null;
                const input = list ?? policy;
                requirePlatform(input);
                const result = consume(() => {
                    const { accountId } = pushIdentity(input.registrationId ?? registrationId);
                    return policy ? this.bots.spaces.setPolicy({ accountId }, policy) : this.bots.spaces.list(accountId, list);
                });
                jsonResponse(res, 200, result);
                return;
            }
            case PLATFORM_APP_PERSONAL_BOTS_PATH:
            case PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH: {
                requirePlatform(context.registrationId, 'device/not-approved');
                const registrationId = context.registrationId;
                const input = path === PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH ? parseBotPersonalMutation(body) : null;
                requirePlatform(path === PLATFORM_APP_PERSONAL_BOTS_PATH || input);
                const result = consume(now => {
                    const principal = pushIdentity(registrationId);
                    return input ? this.bots.mutatePersonalBot(principal.accountId, input, now)
                        : this.bots.personalAppDirectory(principal.accountId, now);
                });
                jsonResponse(res, 200, result);
                return;
            }
            case PLATFORM_APP_BOT_GROUPS_PATH:
            case appBotGroupPaths.update:
            case appBotGroupPaths.join:
            case appBotGroupPaths.leave:
            case appBotGroupPaths.dissolve:
            case appBotGroupPaths.remove:
            case appBotGroupPaths.invites: {
                requirePlatform(context.registrationId, 'device/not-approved');
                const registrationId = context.registrationId;
                if (path === appBotGroupPaths.join) {
                    const { accountId } = pushIdentity(registrationId);
                    this.store.rate(`bot:group:join:${accountId}`, 30, 60_000);
                }
                const result = consume(now => {
                    const { accountId } = pushIdentity(registrationId);
                    return method === 'GET' ? this.bots.groups.directory(accountId)
                        : this.bots.groups.mutate(path, accountId, registrationId, body, now);
                });
                jsonResponse(res, 200, result);
                return;
            }
            case PLATFORM_BOT_GROUP_CONNECT_PATH: {
                const input = parseBotSharedGroupConnectRequest(body);
                requirePlatform(input);
                jsonResponse(res, 200, consume(now => {
                    const principal = pushIdentity(input.registrationId);
                    return this.botRoutes(req, this.bots.groupConnect({ ...input, accountId: principal.accountId, loginSessionId: principal.loginId,
                        deviceId: principal.deviceId, deviceKeyFingerprint: principal.keyFingerprint }, now));
                }));
                return;
            }
            case PLATFORM_BOT_CONNECT_PATH: {
                const input = parseBotConnectRequest(body);
                requirePlatform(input);
                jsonResponse(res, 200, consume(now => {
                    const device = identity();
                    const current = this.auth.appAccessPrincipal(bearer(req), device.keyFingerprint);
                    requirePlatform(current && device.loginSessionId === current.loginSessionId
                        && context.registrationId === input.registrationId, 'auth/invalid');
                    return this.botRoutes(req, this.bots.botConnect({
                        accountId: current.account.accountId,
                        loginSessionId: current.loginSessionId,
                        deviceId: device.issuer,
                        deviceKeyFingerprint: device.keyFingerprint,
                        nodeId: input.nodeId,
                        botId: input.botId,
                        registrationId: input.registrationId,
                    }, now));
                }));
                return;
            }
            case PLATFORM_BUSINESS_BINDINGS_PATH: {
                const input = exact(body, { hostId: hostIdCheck, registrationId: registrationCheck });
                jsonResponse(res, 200, consume(now => {
                    const current = identity();
                    const subject = current.subject;
                    requirePlatform(subject && input.hostId === subject.hostId && input.registrationId === subject.registrationId
                        && subject.deviceId === current.issuer, 'auth/invalid');
                    const rawBinding = this.control.businessBinding({ accountId: subject.accountId, hostId: input.hostId,
                        registrationId: input.registrationId, deviceId: subject.deviceId, now, loginSessionId: current.loginSessionId ?? undefined });
                    const hostIroh = rawBinding.iroh ?? this.iroh.getDescriptor('host', input.hostId);
                    const binding = hostIroh ? parsePlatformBusinessBinding({ ...rawBinding, iroh: hostIroh }) ?? rawBinding : rawBinding;
                    return { binding };
                }));
                return;
            }
            case '/api/v1/business-leases':
            case PLATFORM_BUSINESS_CONNECT_PATH: {
                const withBinding = path === PLATFORM_BUSINESS_CONNECT_PATH;
                const input = exact(body, { hostId: hostIdCheck, registrationId: registrationCheck });
                jsonResponse(res, 200, consume(now => {
                    const current = identity();
                    const subject = current.subject;
                    requirePlatform(subject && current.loginSessionId && input.hostId === subject.hostId
                        && input.registrationId === subject.registrationId && subject.deviceId === current.issuer, 'auth/invalid');
                    const claims = this.control.leaseEligibility({ hostId: input.hostId, registrationId: input.registrationId,
                        accountId: subject.accountId, loginSessionId: current.loginSessionId });
                    requirePlatform(claims.deviceKeyFingerprint === current.keyFingerprint, 'auth/invalid');
                    const rawBinding = withBinding ? this.control.businessBinding({ accountId: subject.accountId, hostId: input.hostId,
                        registrationId: input.registrationId, deviceId: subject.deviceId, now, loginSessionId: current.loginSessionId }) : null;
                    const hostIroh = rawBinding ? (rawBinding.iroh ?? this.iroh.getDescriptor('host', input.hostId)) : null;
                    const binding = rawBinding && hostIroh ? (parsePlatformBusinessBinding({ ...rawBinding, iroh: hostIroh }) ?? rawBinding) : rawBinding;
                    const lease = { ...claims, leaseId: platformId('lease_') };
                    const signed = this.signing.issue({ schemaVersion: 1, purpose: 'business-lease', payload: lease }, { kind: 'host', hostId: input.hostId });
                    this.control.recordLease(lease);
                    if (!binding)
                        return signed;
                    const presence = this.control.hostPresence(input.hostId, now);
                    return { schemaVersion: 1, serverTime: now, binding, lease: signed, presence };
                }));
                return;
            }
            case PLATFORM_IROH_ENDPOINTS_PATH: {
                const input = exactWithOptional(body, { registrationId: registrationCheck, endpointId: isIrohEndpointId }, {
                    relayUrl: isIrohRelayUrl,
                });
                const access = this.auth.appAccessPrincipal(bearer(req));
                jsonResponse(res, 200, consume(now => {
                    const current = identity();
                    requirePlatform(access && current.loginSessionId === access.loginSessionId && current.registrationId === input.registrationId, 'auth/invalid');
                    const desc = this.iroh.register({
                        endpointId: input.endpointId,
                        kind: 'phone',
                        ownerId: input.registrationId,
                        accountId: access.account.accountId,
                        relayUrl: input.relayUrl ?? null,
                        now,
                    });
                    return { status: 'registered', endpointId: desc.endpointId, relayUrl: desc.relayUrl };
                }));
                return;
            }
            case '/api/v1/bridge/iroh-endpoint': {
                const input = exactWithOptional(body, { endpointId: isIrohEndpointId }, {
                    relayUrl: isIrohRelayUrl,
                    directAddrs: (v) => Array.isArray(v) && v.length <= 16 && v.every(isIrohDirectAddr),
                });
                const { hostId, now, desc } = consume(now => {
                    const hostId = identity().issuer;
                    const desc = this.iroh.register({
                        endpointId: input.endpointId,
                        kind: 'host',
                        ownerId: hostId,
                        relayUrl: input.relayUrl ?? null,
                        directAddrs: input.directAddrs ?? null,
                        now,
                    });
                    this.versions.recordHostContact(hostId, now);
                    return { hostId, now, desc };
                });
                this.control.noteHostContact(hostId, now);
                jsonResponse(res, 200, { status: 'registered', endpointId: desc.endpointId, relayUrl: desc.relayUrl });
                return;
            }
            case PLATFORM_SHARE_AUTHORIZATIONS_PATH: {
                const input = parseSessionShareAuthorizationRequest(body);
                requirePlatform(input);
                jsonResponse(res, 200, consume(now => {
                    const hostId = identity().issuer;
                    const lease = this.signing.verifyBusinessLease(input.ownerLease, hostId).payload;
                    const eligibilityEndsAt = this.control.shareAuthorization(hostId, lease, input.sharedWithAccountIds, now);
                    const sharedWithDigest = sha256(platformShareTargetBytes(input.sharedWithAccountIds));
                    const intent = { operationId: input.operationId, hostId, ownerAccountId: lease.accountId,
                        sessionId: input.sessionId, sharedWithDigest, expectedAclRevision: input.expectedAclRevision };
                    // Scope and reserve the business operation across fresh proofs and process restarts.
                    const stableId = `${hostId}:${lease.accountId}:${input.operationId}`;
                    const cached = this.signing.cachedDelivery('session-share-receipt', stableId);
                    if (cached) {
                        requirePlatform(cached.purpose === 'session-share-receipt', 'authority/unavailable');
                        const { nonce: _nonce, issuedAt: _issuedAt, expiresAt, schemaVersion: _schemaVersion, ...priorIntent } = cached.payload;
                        requirePlatform(platformCanonicalJson(priorIntent) === platformCanonicalJson(intent), 'operation/conflict');
                        requirePlatform(now < expiresAt && expiresAt <= eligibilityEndsAt, 'auth/expired');
                        return { receipt: cached };
                    }
                    const expiresAt = Math.min(now + PLATFORM_SHARE_RECEIPT_LIFETIME_MS, eligibilityEndsAt);
                    requirePlatform(Number.isSafeInteger(expiresAt) && now < expiresAt, 'auth/expired');
                    const receipt = this.signing.issue({ schemaVersion: 1, purpose: 'session-share-receipt', payload: {
                            schemaVersion: 1, ...intent, nonce: randomBytes(32).toString('base64url'), issuedAt: now, expiresAt,
                        } }, { kind: 'host', hostId }, stableId);
                    this.store.audit(now, 'session-share.issue', lease.accountId, hostId, input.operationId);
                    return { receipt };
                }));
                return;
            }
            case PLATFORM_NAS_REPORT_PATH: {
                const report = parseNasReport(body);
                requirePlatform(report);
                const { hostId, now, result } = consume(now => {
                    const hostId = identity().issuer;
                    this.versions.recordHostContact(hostId, now);
                    return { hostId, now, result: this.nas.report(hostId, report, now) };
                });
                this.control.noteHostContact(hostId, now);
                jsonResponse(res, 200, result);
                return;
            }
            case PLATFORM_NAS_AUTHORIZE_PATH: {
                const input = parseNasAuthorization(body);
                requirePlatform(input);
                jsonResponse(res, 200, consume(now => {
                    const hostId = identity().issuer;
                    const lease = this.signing.verifyBusinessLease(input.lease, hostId).payload;
                    return this.nas.authorize(hostId, lease, input.resourceId, now);
                }));
                return;
            }
            case resourceReport:
            case resourcePoll:
            case resourceAck: {
                const { hostId, now, result } = consume(now => {
                    const hostId = identity().issuer;
                    if (path === resourcePoll)
                        exact(body, {});
                    const result = path === resourceReport ? this.resources.report(hostId, body)
                        : path === resourcePoll ? this.resources.poll(hostId) : this.resources.ack(hostId, body);
                    this.versions.recordHostContact(hostId, now);
                    return { hostId, now, result };
                });
                this.control.noteHostContact(hostId, now);
                jsonResponse(res, 200, result);
                return;
            }
            case PLATFORM_BRIDGE_OBSERVATION_PATH: {
                const { hostId, now } = consume(now => {
                    const hostId = identity().issuer;
                    this.versions.recordObservation('bridge', hostId, body, now, proof.payload.challenge.issuedAt);
                    this.versions.recordHostContact(hostId, now);
                    return { hostId, now };
                });
                this.control.noteHostContact(hostId, now);
                jsonResponse(res, 200, { reportedAt: now });
                return;
            }
            case PLATFORM_BRIDGE_SESSION_REPORTS_PATH: {
                const report = parsePlatformSessionInventoryReport(body);
                requirePlatform(report);
                const publish = consume(now => {
                    const hostId = identity().issuer;
                    const accept = this.control.prepareSessionInventory(hostId, report, now);
                    this.versions.recordHostContact(hostId, now);
                    return accept;
                });
                jsonResponse(res, 200, publish());
                return;
            }
            case '/api/v1/bridge/registrations': {
                const input = exactWithOptional(body, { hostId: hostIdCheck, publicKey: publicKeyCheck, displayName: textCheck, description: textCheck,
                    osVersion: textCheck, dshVersion: textCheck, bridgeVersion: textCheck }, {
                    fixedOwnerDomainId: fingerprintCheck,
                    endpoint: (v) => validEndpoint(v),
                    botTaskEndpoint: (v) => parseBotTaskEndpoint(v) !== null,
                    botTaskCapabilities: isBotTaskCapabilities,
                    botDshEndpoint: (v) => parseBotDshEndpoint(v) !== null,
                });
                // An endpoint only has meaning for the domain the host declares; a lonely endpoint is a
                // malformed registration rather than a report that silently drops the domain.
                requirePlatform(input.endpoint === undefined || input.fixedOwnerDomainId !== undefined);
                const { registered, now } = consume(now => {
                    const host = identity();
                    requirePlatform(host.issuer === input.hostId && host.publicKey === input.publicKey, 'auth/invalid');
                    const registered = this.control.registerHost(input);
                    if (input.endpoint?.iroh) {
                        this.iroh.register({
                            endpointId: input.endpoint.iroh.endpointId,
                            kind: 'host',
                            ownerId: registered.hostId,
                            relayUrl: input.endpoint.iroh.relayUrl ?? null,
                            directAddrs: input.endpoint.iroh.directAddrs ?? null,
                            now,
                        });
                    }
                    this.versions.recordHostRegistration(registered, now);
                    return { registered, now };
                });
                this.control.noteHostContact(registered.hostId, now);
                jsonResponse(res, 202, registered);
                return;
            }
            case '/api/v1/bridge/control': {
                const input = exact(body, { afterCursor: integerCheck, reconcileOperationIds: (v) => Array.isArray(v) && v.length <= 16 && v.every(operationIdCheck) && new Set(v).size === v.length,
                    waitMs: (v) => integerCheck(v) && v <= 25_000 });
                const { hostId, now } = consume(now => {
                    const hostId = identity().issuer;
                    this.versions.recordHostContact(hostId, now);
                    return { hostId, now };
                });
                this.control.noteHostContact(hostId, now);
                // A fresh authenticated HTTP resume takes over a half-open stream.
                const takeover = this.streams.get(hostId);
                if (takeover) {
                    this.controlStats.httpTakeovers++;
                    takeover();
                }
                const result = await this.poll(() => !res.destroyed && !req.socket.destroyed, hostId, input.afterCursor, input.reconcileOperationIds, input.waitMs);
                res.setHeader(CONTROL_STREAM_HEADER, CONTROL_STREAM_VERSION);
                if (!res.destroyed)
                    jsonResponse(res, 200, result);
                return;
            }
            case '/api/v1/bridge/control-acks': {
                const { hostId, now, result } = consume(now => {
                    const hostId = identity().issuer;
                    const ack = this.control.ack(hostId, body);
                    this.versions.recordHostContact(hostId, now);
                    return { hostId, now, result: this.controlResult(hostId, ack, now) };
                });
                this.control.noteHostContact(hostId, now);
                jsonResponse(res, 200, result);
                return;
            }
        }
    }
    botNodeIdentity(path, nodeId, publicKey) {
        requirePlatform(isBotNodeId(nodeId));
        const pinned = (path === PLATFORM_BOT_NODE_REPORT_PATH || path === PLATFORM_BOT_NODE_USAGE_PATH || path === PLATFORM_BOT_NODE_OBSERVATION_PATH
            || path === PLATFORM_BOT_NODE_REVIEW_STATUS_PATH
            || path === PLATFORM_BOT_NODE_PUSH_EVENTS_PATH || path === PLATFORM_BOT_NODE_GROUP_PUSH_EVENTS_PATH
            || path === PLATFORM_BOT_NODE_DSH_LEASES_PATH || path === PLATFORM_BOT_NODE_DSH_CONFIG_LEASES_PATH
            || path === PLATFORM_BOT_NODE_TASK_DIRECTORY_PATH || path === PLATFORM_BOT_NODE_TASK_LEASES_PATH
            || path === envPaths.nodeList || path === PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH || skillMethodForPath('node', path))
            ? this.bots.approvedNodeKey(nodeId)
            : this.bots.nodeKey(nodeId);
        if (path === PLATFORM_BOT_NODE_REGISTER_PATH) {
            requirePlatform(publicKey && (!pinned || pinned.publicKey === publicKey), 'auth/invalid');
            return { nodeId, publicKey, keyFingerprint: ed25519Fingerprint(publicKey) };
        }
        requirePlatform(pinned && publicKey === null, 'auth/invalid');
        return { nodeId, ...pinned };
    }
    async pollBotNode(req, res, nodeId, keyFingerprint, afterCursor, reconcileOperationIds, waitMs) {
        requirePlatform(this.botPolling.size < 128 && !this.botPolling.has(nodeId), 'rate/limited');
        this.botPolling.add(nodeId);
        const ac = new AbortController();
        const abort = () => ac.abort();
        res.once('close', abort);
        const started = performance.now();
        const maximumWait = Math.min(waitMs, BOT_CONTROL_MAX_WAIT_MS);
        try {
            while (!res.destroyed && !req.socket.destroyed) {
                const { response, now } = this.store.transaction(now => {
                    requirePlatform(this.bots.nodeKey(nodeId)?.keyFingerprint === keyFingerprint, 'auth/invalid');
                    return { response: this.bots.poll(nodeId, afterCursor, reconcileOperationIds, now), now };
                });
                this.bots.noteNodeContact(nodeId, now);
                const deadline = started + this.bots.sharedGroupPollWait(nodeId, maximumWait);
                if (response.deliveries.length || response.reconciliation.length || response.restrictionPendingRevision !== null
                    || performance.now() >= deadline) {
                    return response;
                }
                const remaining = Math.max(1, Math.min(1_000, deadline - performance.now()));
                await this.bots.waitForNodeActivity(nodeId, remaining, ac.signal);
            }
            return null;
        }
        finally {
            res.off('close', abort);
            this.botPolling.delete(nodeId);
        }
    }
    async provenBotNode(req, res, path) {
        requirePlatform(header(req, 'authorization') === undefined && header(req, 'cookie') === undefined, 'auth/invalid');
        this.store.rate('bot:proof:use', 600, 60_000);
        const [purpose, method] = botNodeRoutes[path];
        const proof = parseBotNodeHttpSignedProof(encodedHeader(req, BOT_NODE_PROOF_HEADER));
        requirePlatform(proof, 'auth/invalid');
        const context = exact(encodedHeader(req, BOT_NODE_IDENTITY_HEADER), botNodeIdentityFields);
        let body;
        let bodyDigest;
        if (method === 'GET') {
            emptyBody(req);
            const poll = parseBotNodeControlPollRequest(encodedHeader(req, BOT_NODE_POLL_HEADER));
            requirePlatform(poll);
            body = poll;
            bodyDigest = sha256(botCanonicalJson(poll));
        }
        else {
            const bytes = await readBytes(req, jsonType);
            body = parseCanonical(bytes);
            bodyDigest = sha256(bytes);
        }
        const request = { path, method, purpose, bodyDigest };
        const identity = () => this.botNodeIdentity(path, context.nodeId, context.publicKey);
        const id = proof.payload.challenge.challengeId;
        const consume = (fn) => this.botProofs.consume(id, proof, request, identity, fn);
        if (path === envPaths.nodeList) {
            environmentHeaders(req, res, 'node');
            const input = parseEnvironmentRequest('nodeList', body);
            requirePlatform(input);
            jsonResponse(res, 200, consume(now => this.environments.nodeList(identity(), input, now)));
            return;
        }
        const operation = skillMethodForPath('node', path);
        if (operation) {
            skillHeaders(req, res, 'node');
            requirePlatform(operation === 'plan' || operation === 'download' || operation === 'report' || operation === 'status'
                || (this.library && operation === 'inventory'));
            const input = parseSkillRequest('node', operation, body);
            requirePlatform(input);
            const verified = consume(identity);
            const actor = { nodeId: verified.nodeId, keyFingerprint: verified.keyFingerprint };
            const reauthenticate = () => {
                const live = identity();
                requirePlatform(live.nodeId === verified.nodeId && live.publicKey === verified.publicKey
                    && live.keyFingerprint === verified.keyFingerprint, 'auth/invalid');
            };
            jsonResponse(res, 200, await this.skillUploads.execute(actor, operation, input, reauthenticate));
            return;
        }
        switch (path) {
            case PLATFORM_BOT_NODE_REGISTER_PATH: {
                const { registered, now } = consume(now => {
                    const node = identity();
                    const registered = this.bots.registerNode(body);
                    requirePlatform(registered.nodeId === node.nodeId && registered.publicKey === node.publicKey, 'auth/invalid');
                    this.versions.resetObservation(registered.nodeId, registered.nodeEpoch, now);
                    return { registered, now };
                });
                this.bots.noteNodeContact(registered.nodeId, now);
                jsonResponse(res, 202, registered);
                return;
            }
            case PLATFORM_BOT_NODE_OBSERVATION_PATH: {
                const { nodeId, now } = consume(now => {
                    const nodeId = identity().nodeId;
                    this.versions.recordObservation('bot-runtime', nodeId, body, now, proof.payload.challenge.issuedAt);
                    return { nodeId, now };
                });
                this.bots.noteNodeContact(nodeId, now);
                jsonResponse(res, 200, { reportedAt: now });
                return;
            }
            case PLATFORM_BOT_NODE_REVIEW_STATUS_PATH: {
                const result = consume(now => this.bots.reportReviewStatus(identity().nodeId, body, now, proof.payload.challenge.issuedAt));
                jsonResponse(res, 200, result);
                return;
            }
            case PLATFORM_BOT_NODE_REPORT_PATH: {
                const { nodeId, now, result } = consume(now => {
                    const nodeId = identity().nodeId;
                    return { nodeId, now, result: this.bots.reportCatalog(nodeId, body, now, proof.payload.challenge.issuedAt) };
                });
                this.bots.noteNodeContact(nodeId, now);
                jsonResponse(res, 200, result);
                return;
            }
            case PLATFORM_BOT_NODE_TASK_DIRECTORY_PATH:
            case PLATFORM_BOT_NODE_TASK_LEASES_PATH: {
                const signed = consume(now => {
                    const { nodeId, keyFingerprint } = identity();
                    if (path === PLATFORM_BOT_NODE_TASK_LEASES_PATH) {
                        const input = parseBotTaskLeaseRequest(body);
                        requirePlatform(input);
                        return this.signing.signTask(this.control.botDsh.taskLease(nodeId, keyFingerprint, input, now));
                    }
                    const input = parseBotTaskDirectoryRequest(body);
                    requirePlatform(input);
                    return this.signing.signTask(this.control.botDsh.taskDirectory(nodeId, keyFingerprint, input, now));
                });
                jsonResponse(res, 200, signed);
                return;
            }
            case PLATFORM_BOT_NODE_DSH_LEASES_PATH: {
                const input = parseBotDshLeaseRequest(body);
                requirePlatform(input);
                const lease = consume(now => {
                    const node = identity();
                    const payload = this.control.botDsh.lease(node.nodeId, node.keyFingerprint, input, now);
                    return this.signing.issue({ schemaVersion: 1, purpose: 'bot-dsh-lease', payload }, { kind: 'host', hostId: payload.hostId });
                });
                jsonResponse(res, 200, lease);
                return;
            }
            case PLATFORM_BOT_NODE_DSH_CONFIG_LEASES_PATH: {
                const input = parseBotDshConfigLeaseRequest(body);
                requirePlatform(input);
                const pair = consume(now => {
                    const node = identity();
                    const prepared = this.control.botDsh.issueConfigLeasePair(node.nodeId, node.keyFingerprint, input, now);
                    const lease = this.signing.issue({ schemaVersion: 1, purpose: 'bot-dsh-lease', payload: prepared.ordinary }, { kind: 'host', hostId: prepared.ordinary.hostId });
                    const pairedLeaseDigest = sha256(platformCanonicalJson(lease));
                    const configPayload = prepared.configFor(pairedLeaseDigest);
                    const configLease = this.signing.issue({ schemaVersion: 1, purpose: 'bot-dsh-config-lease', payload: configPayload }, { kind: 'host', hostId: configPayload.hostId });
                    return { schemaVersion: 1, lease, configLease };
                });
                jsonResponse(res, 200, pair);
                return;
            }
            case PLATFORM_BOT_NODE_USAGE_PATH: {
                const { nodeId, now, result } = consume(now => {
                    const nodeId = identity().nodeId;
                    return { nodeId, now, result: this.bots.reportUsage(nodeId, body, now) };
                });
                this.bots.noteNodeContact(nodeId, now);
                jsonResponse(res, 200, result);
                return;
            }
            case PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH: {
                const input = parseBotPersonalNodeSyncRequest(body);
                requirePlatform(input);
                const result = consume(now => this.bots.syncPersonalBots(identity().nodeId, input, now));
                jsonResponse(res, 200, result);
                return;
            }
            case PLATFORM_BOT_NODE_CONTROL_PATH: {
                const pollInput = parseBotNodeControlPollRequest(body);
                requirePlatform(pollInput);
                const { nodeId, keyFingerprint, now } = consume(now => ({ ...identity(), now }));
                this.bots.noteNodeContact(nodeId, now);
                const result = await this.pollBotNode(req, res, nodeId, keyFingerprint, pollInput.afterCursor, pollInput.reconcileOperationIds, pollInput.waitMs);
                if (!res.destroyed)
                    jsonResponse(res, 200, result);
                return;
            }
            case PLATFORM_BOT_NODE_CONTROL_ACKS_PATH: {
                const { nodeId, now, result } = consume(now => {
                    const nodeId = identity().nodeId;
                    return { nodeId, now, result: this.bots.ack(nodeId, body, now) };
                });
                this.bots.noteNodeContact(nodeId, now);
                jsonResponse(res, 200, result);
                return;
            }
            case PLATFORM_BOT_NODE_PUSH_EVENTS_PATH: {
                const input = parseBotPushEventRequest(body) ?? parseBotTaskPushCapabilitiesRequest(body);
                requirePlatform(input);
                const { nodeId, now, result } = consume(now => {
                    const nodeId = identity().nodeId;
                    const result = input.action === 'capabilities'
                        ? this.botPush.taskCapabilities(nodeId, input, now)
                        : this.botPush.writeEvent(nodeId, input, now);
                    return { nodeId, now, result };
                });
                this.bots.noteNodeContact(nodeId, now);
                jsonResponse(res, 200, result);
                return;
            }
            case PLATFORM_BOT_NODE_GROUP_PUSH_EVENTS_PATH: {
                const input = parseBotGroupPushEventRequest(body);
                requirePlatform(input);
                const { nodeId, now, result } = consume(now => {
                    const nodeId = identity().nodeId;
                    return { nodeId, now, result: this.botPush.writeGroupEvent(nodeId, input, now) };
                });
                this.bots.noteNodeContact(nodeId, now);
                jsonResponse(res, 200, result);
                return;
            }
        }
    }
    /** Loopback-only check queried by `cetus-iroh-relay` AccessControl. */
    isIrohEndpointAllowed(endpointId) {
        const row = this.iroh.lookupByEndpointId(endpointId);
        if (!row)
            return false;
        if (row.kind === 'host') {
            const host = this.store.db.prepare('SELECT entity FROM platform_control_hosts WHERE host_id=?').get(row.owner_id);
            if (!host)
                return false;
            try {
                const parsed = JSON.parse(host.entity);
                return parsed.status === 'enabled' && parsed.approval === 'approved';
            }
            catch {
                return false;
            }
        }
        if (row.kind === 'phone') {
            const phone = this.store.db.prepare('SELECT entity FROM platform_control_phones WHERE registration_id=?').get(row.owner_id);
            if (!phone)
                return false;
            try {
                const parsed = JSON.parse(phone.entity);
                return parsed.status === 'enabled' && parsed.approval === 'approved';
            }
            catch {
                return false;
            }
        }
        return true;
    }
}
