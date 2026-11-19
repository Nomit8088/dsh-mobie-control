export type ApkSignatureConfig = {
    javaPath: string;
    apksignerJarPath: string;
    certificateSha256: string;
};
export type ApkSignatureVerifier = (apkPath: string) => Promise<readonly string[]>;
export declare function configureApkSignature(config: ApkSignatureConfig, verify?: ApkSignatureVerifier): {
    certificateSha256: string;
    verify(apkPath: string): Promise<void>;
};
