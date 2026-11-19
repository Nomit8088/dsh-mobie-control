import { platformParseData } from './platform-data.ts';
import { platformExact, platformInteger } from './platform.ts';

export const PLATFORM_APP_VERSION_REPORT_PATH = '/api/v1/app/version-report' as const;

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
