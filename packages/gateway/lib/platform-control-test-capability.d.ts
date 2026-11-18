declare const fixtureBrand: unique symbol;
export interface PlatformControlTestCapability {
    readonly [fixtureBrand]: true;
}
export interface PlatformControlFixturePin {
    hostId: string;
    publicKey: string;
}
export interface PlatformControlFixtureEvidence extends PlatformControlFixturePin {
    signature: string;
}
export declare function platformControlFixtureBytes(pin: PlatformControlFixturePin): Uint8Array;
/** Only import this factory from in-process test setup. Pins and evidence are local inputs. */
export declare function verifyPlatformControlFixtures(pins: readonly PlatformControlFixturePin[], evidence: readonly PlatformControlFixtureEvidence[]): PlatformControlTestCapability;
export declare function isVerifiedControlFixture(capability: PlatformControlTestCapability | undefined, hostId: string, publicKey: string): boolean;
export {};
