export declare function spkiFingerprint(certPem: string): string;
export declare function localIpAddresses(): string[];
export interface GatewayTlsMaterial {
    certPem: string;
    keyPem: string;
    spkiFingerprint: string;
}
export declare function getOrCreateGatewayTls(dataDir: string, publicIp?: string): Promise<GatewayTlsMaterial>;
