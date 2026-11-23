import type { PlatformRuntimeFence, PlatformScope } from "../store/platform-scope.ts";

/** Phase-one Android notifications. Business policy is independent of the native presenter. */
export interface HostNotificationPreferences { messages: boolean; background: boolean; hidePreview?: boolean; }
export interface NotificationHostState extends HostNotificationPreferences {
  hostId: string; bindingId: string; hostName: string; connected: boolean;
  completionSupported: boolean; suspended: boolean;
}
export type BackgroundGuideTarget = "autostart" | "battery" | "app_details";
export interface BackgroundGuideDevice { manufacturer: string; brand: string; }
export interface BackgroundGuideStep {
  id: string; title: string; detail: string;
  /** Only system API readings may be enabled/restricted. Vendor toggles stay manual/unknown. */
  status: "enabled" | "restricted" | "manual" | "unknown";
  target?: BackgroundGuideTarget;
}
export interface BackgroundGuideSnapshot {
  family: "xiaomi" | "huawei" | "oppo" | "vivo" | "samsung" | "generic";
  title: string; system: BackgroundGuideStep[]; vendor: BackgroundGuideStep[];
}
export interface NotificationRuntimeSnapshot {
  supported: boolean; permissionGranted: boolean; backgroundRunning: boolean;
  hosts: NotificationHostState[]; error?: string;
  channels?: Record<string, boolean>;
  backgroundRestricted?: boolean;
  batteryOptimizationIgnored?: boolean;
  backgroundGuide?: BackgroundGuideSnapshot;
}
export interface PlatformNotificationDestination {
  scope: PlatformScope;
  fence: PlatformRuntimeFence;
  sessionId: string;
  accessRevision?: number;
  pending?: { kind: "approval" | "question"; pendingId: string };
  expiresAt: number;
}

export interface NotificationDestination {
  platform?: PlatformNotificationDestination;
  hostId?: string; bindingId?: string; sessionId?: string;
  screen?: "session" | "pending" | "device_control" | "host_detail";
  requestId?: string;
}
export interface NotificationRuntime {
  snapshot(): NotificationRuntimeSnapshot;
  subscribe(listener: () => void): () => void;
  start(): Promise<void>;
  refreshHosts(): Promise<void>;
  setHostPreferences(hostId: string, patch: Partial<HostNotificationPreferences>): Promise<void>;
  requestPermission(): Promise<boolean>;
  openSettings(): Promise<void>;
  openBackgroundSettings?(): Promise<void>;
  openBackgroundGuideStep?(step: BackgroundGuideTarget): Promise<void>;
  setForeground(foreground: boolean): void;
  setVisibleSession(hostId: string | null, sessionId: string | null): void;
  suspendHost(hostId: string): Promise<void>;
  resumeHost(hostId: string): Promise<void>;
  subscribeNavigation(listener: (target: NotificationDestination) => void): () => void;
  dispose(): void;
}
