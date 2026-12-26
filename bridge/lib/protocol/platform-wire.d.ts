import { type PlatformResult, type PlatformSigned } from './platform.ts';
/** Canonical wire JSON only. Comparing the original bytes also rejects duplicate JSON members. */
export declare function parsePlatformCanonicalWire(bytes: Uint8Array): PlatformResult<unknown>;
/** Parse only; callers must verify purpose/issuer/audience/signature/time before trusting the result. */
export declare function parsePlatformSignedWire(bytes: Uint8Array): PlatformResult<PlatformSigned>;
