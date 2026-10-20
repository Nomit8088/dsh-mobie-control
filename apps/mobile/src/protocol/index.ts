/**
 * mobile/v1 App protocol client (P2).
 *
 * Pure TypeScript (no React Native / Expo imports) so the same modules run in
 * the Android App, in Node unit tests and in the Node e2e harness:
 *   - pairing.ts    QR/manual target -> pinned HTTPS claim -> HostBinding
 *   - connection.ts challenge/hello_ok handshake, RPC, heartbeat, subscriptions,
 *                   assistant-stream validation, pending fan-out
 *   - app-client.ts AppClient facade: host switching, auto-reconnect, §6.6 recovery
 *   - certificate.ts binding-certificate verification through DeviceCrypto
 *   - errors.ts     client error model + close-code decision table
 */
export { createAppClient, AppClientImpl, computeBackoffDelay } from "./app-client.ts";
export {
  createConnection,
  ProtocolConnection,
  DEFAULT_CLIENT_CAPS,
  type ConnectionCallbacks,
  type ConnectionOptions,
  type ServerFrame,
} from "./connection.ts";
export { verifyBindingCertificate, formatHostFingerprint, isPublicKeyB64url, type CertificateFailure, type CertificateVerification } from "./certificate.ts";
export {
  claimUrlFor,
  createPairingApi,
  manualPairingTarget,
  pairOverTransport,
  pairWithQr,
  resolvePairingUri,
  validatePairingWsUrl,
  type ManualPairingInput,
  type ManualPairingTarget,
  type PairingDependencies,
  type PairingQrInput,
  type ResolvedPairingTarget,
} from "./pairing.ts";
export {
  gatewayHttpsOrigin,
  issueGatewaySession,
  listGatewayHosts,
  normalizeGatewayWssUrl,
  type GatewayAuthDeps,
  type GatewayHostItem,
  type GatewaySession,
} from "./gateway-auth.ts";
export {
  ClientProtocolError,
  PairingError,
  isFatalClose,
  isRepairRequiredClose,
  isRetryableCloseCode,
  isRevokedClose,
  type CloseInfo,
  type CloseSource,
} from "./errors.ts";
