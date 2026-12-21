import { platformParseData } from './platform-data.ts';
import { platformExact, platformInteger } from './platform.ts';

export const PLATFORM_APP_VERSION_REPORT_PATH = '/api/v1/app/version-report' as const;
export const PLATFORM_BRIDGE_OBSERVATION_PATH = '/api/v1/bridge/observation';
export const PLATFORM_BOT_NODE_OBSERVATION_PATH = '/api/v1/bot-nodes/observation';
export const CAP_UPGRADE_OBSERVATION = 'upgrade/v1/observation';

const reasons = {
  bridge: ['mobile-v3', 'bot-v1', 'bot-v2', 'approval', 'question', 'agent', 'environment-lock', 'resource-claim'],
  'bot-runtime': ['chat', 'schedule', 'obsidian-git', 'browser', 'computer', 'task', 'plan'],
} as const;
export const UPGRADE_CAPABILITIES = {
  bridge: ['upgrade/v1/drain', 'upgrade/v1/bridge-supervisor'],
  'bot-runtime': ['upgrade/v1/drain', 'upgrade/v1/bot-host-agent'],
} as const;
type Product = keyof typeof reasons;
export type UpgradeBusyReason = typeof reasons[Product][number];
export type UpgradeCapability = typeof UPGRADE_CAPABILITIES[Product][number];
export interface UpgradeObservation {
  capability: typeof CAP_UPGRADE_OBSERVATION;
  actualReference: string | null;
  health: 'healthy' | 'degraded' | 'unhealthy' | 'unknown';
  busy: boolean | null;
  busyReasons: readonly UpgradeBusyReason[];
  upgradeCapabilities: readonly UpgradeCapability[];
  protocol: string;
  capabilities: readonly string[];
  databaseVersion: number | null;
}

const token = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(v);
const unique = (v: unknown, allowed?: readonly string[]) => Array.isArray(v) && v.length <= (allowed?.length ?? 128)
  && v.every(item => allowed ? allowed.includes(item) : token(item) && !item.startsWith('upgrade/')) && new Set(v).size === v.length;

export function parseUpgradeObservation(value: unknown, product: Product): UpgradeObservation | null {
  return platformParseData<UpgradeObservation>(value, data => {
    if (!platformExact(data, {
      capability: v => v === CAP_UPGRADE_OBSERVATION,
      actualReference: v => v === null || (typeof v === 'string' && /^sha256:[0-9a-f]{64}$/.test(v)),
      health: v => v === 'healthy' || v === 'degraded' || v === 'unhealthy' || v === 'unknown',
      busy: v => v === null || typeof v === 'boolean',
      busyReasons: v => unique(v, reasons[product]),
      upgradeCapabilities: v => unique(v, UPGRADE_CAPABILITIES[product]),
      protocol: token,
      capabilities: v => unique(v),
      databaseVersion: v => v === null || (product === 'bot-runtime' && platformInteger(v) && (v as number) > 0),
    })) return false;
    const report = data as UpgradeObservation;
    return (report.busy === true) === (report.busyReasons.length > 0);
  });
}

/** PackageManager build values. Account and installation identity come from the proof and access token. */
export interface PlatformAppVersionReport {
  versionName: string;
  versionCode: number;
}

export function parsePlatformAppVersionReport(value: unknown): PlatformAppVersionReport | null {
  return platformParseData<PlatformAppVersionReport>(value, data => platformExact(data, {
    versionName: value => typeof value === 'string' && value.length <= 128 && value.length > 0
      && value === value.trim() && !/[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(value),
    versionCode: value => platformInteger(value) && (value as number) > 0,
  }));
}
