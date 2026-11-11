/** Phone-owned system dictation. Recognition text never sends a chat message by itself. */
export type SpeechPhase = "idle" | "starting" | "listening" | "transcribing";
export type SpeechError = "unavailable" | "permission_denied" | "permission_blocked" | "network" | "audio" |
  "no_match" | "busy" | "language_unavailable" | "timeout" | "failed" | "too_long";
export interface SpeechSnapshot {
  readonly phase: SpeechPhase;
  readonly availability: "unknown" | "available" | "unavailable";
  readonly error?: SpeechError;
}
export interface SpeechDraftTarget {
  /** Includes host, binding, connection generation/boot, route and local draft/session owner. */
  scope: string;
  /** Changes on every edit, including edit-then-restore to identical text. */
  revision: number;
  text: string;
}
export interface SpeechSessionOptions {
  /** Null when this surface is inactive, restoring or locked for sending. Read live state. */
  readDraft(): SpeechDraftTarget | null;
  /** Called synchronously only after the captured scope/revision/text still match. */
  applyDraft(text: string): void;
  foreground?: boolean;
}
export interface SpeechSession {
  getSnapshot(): SpeechSnapshot;
  subscribe(listener: () => void): () => void;
  /** Capability probe only. Never opens a permission prompt. */
  refresh(): Promise<void>;
  /** Explicit user gesture only; may open the microphone permission dialog. */
  start(): Promise<void>;
  stop(): Promise<void>;
  cancel(): void;
  /** Re-check live scope and input revision on external store changes. */
  sync(): void;
  setForeground(foreground: boolean): void;
  dispose(): void;
}
export interface SpeechInput { createSession(options: SpeechSessionOptions): SpeechSession; }

export interface SpeechNativeEvent {
  requestId: string;
  kind: "listening" | "transcribing" | "result" | "error" | "cancelled";
  text?: string;
  code?: SpeechError;
}
export interface SpeechBridge {
  capabilities(): Promise<{ available: boolean }>;
  /** The native owner cancels this exact gesture on Activity stop; pause alone can be a permission dialog. */
  requestPermission(requestId: string): Promise<"granted" | "denied" | "blocked" | "cancelled">;
  start(requestId: string): Promise<void>;
  stop(requestId: string): Promise<void>;
  cancel(requestId: string): Promise<void>;
  subscribe(listener: (event: SpeechNativeEvent) => void): () => void;
}
