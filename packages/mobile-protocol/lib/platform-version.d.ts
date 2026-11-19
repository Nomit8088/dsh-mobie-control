export declare const PLATFORM_APP_VERSION_REPORT_PATH: "/api/v1/app/version-report";
/** PackageManager build values. Account and installation identity come from the proof and access token. */
export interface PlatformAppVersionReport {
    versionName: string;
    versionCode: number;
}
export declare function parsePlatformAppVersionReport(value: unknown): PlatformAppVersionReport | null;
