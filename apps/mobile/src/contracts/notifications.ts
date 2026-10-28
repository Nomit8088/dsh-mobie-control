/** Phase-one Android notifications. Business policy is independent of the native presenter. */
export interface HostNotificationPreferences { messages: boolean; background: boolean; }
export interface NotificationHostState extends HostNotificationPreferences {
  hostId: string; bindingId: string; hostName: string; connected: boolean;
  completionSupported: boolean; suspended: boolean;
}
export interface NotificationRuntimeSnapshot {
  supported: boolean; permissionGranted: boolean; backgroundRunning: boolean;
  hosts: NotificationHostState[]; error?: string;
  channels?: Record<string, boolean>;
  backgroundRestricted?: boolean;
  batteryOptimizationIgnored?: boolean;
}
export interface NotificationDestination {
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
  setForeground(foreground: boolean): void;
  setVisibleSession(hostId: string | null, sessionId: string | null): void;
  suspendHost(hostId: string): Promise<void>;
  resumeHost(hostId: string): Promise<void>;
  subscribeNavigation(listener: (target: NotificationDestination) => void): () => void;
  dispose(): void;
}
