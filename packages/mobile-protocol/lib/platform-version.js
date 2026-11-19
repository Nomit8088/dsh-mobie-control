import { platformParseData } from "./platform-data.js";
import { platformExact, platformInteger } from "./platform.js";
export const PLATFORM_APP_VERSION_REPORT_PATH = '/api/v1/app/version-report';
export function parsePlatformAppVersionReport(value) {
    return platformParseData(value, data => platformExact(data, {
        versionName: value => typeof value === 'string' && value.length <= 128 && value.length > 0
            && value === value.trim() && !/[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(value),
        versionCode: value => platformInteger(value) && value > 0,
    }));
}
