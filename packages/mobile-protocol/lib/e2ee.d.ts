export declare const E2EE_COUNTER_MAX = 4294967295;
/** Raw device payload that still seals under the 256 KiB phone-to-bridge limit. */
export declare const E2EE_DEVICE_TOOL_RESULT_MAX_BYTES: number;
/** Wire bytes including the AEAD tag, unpadded base64url and seal envelope. */
export declare function e2eeSealedFrameBytes(plaintextBytes: number, counter?: number): number;
/** Plaintext ceiling that remains sendable even at the largest valid counter. */
export declare function e2eePlaintextBudget(maxFrameBytes: number): number;
export interface E2eeContext {
    hostId: string;
    deviceId: string;
    bindingId: string;
    authEpoch: number;
    generation: number;
    hostBootId: string;
}
export interface E2eeEphemeral {
    secretKey: Uint8Array;
    publicKey: string;
}
export interface E2eeHello {
    t: "e2ee/hello";
    v: 1;
    ek: string;
    sig: string;
}
export interface E2eeAccept {
    t: "e2ee/accept";
    v: 1;
    ek: string;
    sig: string;
}
export declare function e2eeHelloTranscript(ctx: E2eeContext, clientEk: string): string;
export declare function e2eeAcceptTranscript(ctx: E2eeContext, clientEk: string, serverEk: string): string;
export declare function createE2eeEphemeral(seed?: Uint8Array): E2eeEphemeral;
export declare function readE2eeHello(value: unknown): E2eeHello | undefined;
export declare function readE2eeAccept(value: unknown): E2eeAccept | undefined;
export declare class E2eeSession {
    private sendCounter;
    private recvCounter;
    private readonly role;
    private readonly c2s;
    private readonly s2c;
    private constructor();
    /** Consumes secretKey. Both sides must use the same accept transcript. */
    static open(input: {
        role: "client" | "host";
        secretKey: Uint8Array;
        remotePublicKey: string;
        acceptTranscript: string;
    }): E2eeSession;
    seal(plaintextJson: string): string;
    open(envelope: unknown): string;
}
