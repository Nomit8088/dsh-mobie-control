/**
 * Theme + accessibility settings provider.
 *
 * Owns the user-facing appearance and session display settings and the system
 * accessibility flag for reduced motion. Settings are
 * persisted through the injected KeyValueStore (expo-secure-store on Android)
 * under `dsh-mobile/settings/v1`; they are app-wide, never per host.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AccessibilityInfo, AppState, useColorScheme } from "react-native";

import { getNativeModule } from "../../modules/dsh-mobile-native/index.ts";
import type { KeyValueStore } from "../contracts/storage.ts";
import {
  chatZoomPercent,
  type FontScaleName,
  type ResolvedScheme,
  type ThemeMode,
} from "./types.ts";
import {
  DEFAULT_AVATAR_PRESET,
  isValidAvatarDataUri,
  normalizeAssistantName,
  normalizeAvatarPreset,
  type AssistantAvatarPreset,
} from "./appearance-identity.ts";
import {
  DEFAULT_TERMINAL_CURSOR_STYLE,
  DEFAULT_TERMINAL_FONT_SIZE,
  DEFAULT_TERMINAL_THEME,
  normalizeTerminalCursorStyle,
  normalizeTerminalFontSize,
  normalizeTerminalTheme,
  type TerminalCursorStyle,
  type TerminalFontSizeId,
  type TerminalThemeId,
} from "./terminal-themes.ts";

/**
 * Logical key inside the bootstrap-provided settings store
 * (`createSecureStore("dsh-mobile/settings/v1/")` namespaces it physically).
 */
export const SETTINGS_STORAGE_KEY = "appearance";
export const SETTINGS_AVATAR_STORAGE_KEY = "appearance.avatar";

export interface AppearanceSettings {
  mode: ThemeMode;
  fontScale: FontScaleName;
  chatZoom: number;
  haptics: boolean;
  simplifiedShadows: boolean;
  showSessionGoal: boolean;
  showSessionSendQueue: boolean;
  showSessionActivities: boolean;
  showSessionTurnScrubber: boolean;
  assistantName: string;
  assistantAvatarPreset: AssistantAvatarPreset;
  terminalTheme: TerminalThemeId;
  terminalFontSize: TerminalFontSizeId;
  terminalCursorStyle: TerminalCursorStyle;
}

const DEFAULT_SETTINGS: AppearanceSettings = {
  mode: "dark",
  fontScale: "standard",
  chatZoom: 100,
  haptics: true,
  simplifiedShadows: false,
  showSessionGoal: true,
  showSessionSendQueue: true,
  showSessionActivities: true,
  showSessionTurnScrubber: true,
  assistantName: "",
  assistantAvatarPreset: DEFAULT_AVATAR_PRESET,
  terminalTheme: DEFAULT_TERMINAL_THEME,
  terminalFontSize: DEFAULT_TERMINAL_FONT_SIZE,
  terminalCursorStyle: DEFAULT_TERMINAL_CURSOR_STYLE,
};

export interface ThemeContextValue {
  settings: AppearanceSettings;
  assistantAvatarUri: string | null;
  resolvedScheme: ResolvedScheme;
  reduceMotion: boolean;
  systemReduceMotion: boolean;
  motionReady: boolean;
  /** Long-running decoration also stops when the app leaves the foreground. */
  motionPaused: boolean;
  settingsLoaded: boolean;
  setMode(mode: ThemeMode): void;
  setFontScale(fontScale: FontScaleName): void;
  setChatZoom(percent: number): void;
  setHaptics(value: boolean): void;
  setSimplifiedShadows(value: boolean): void;
  setShowSessionGoal(value: boolean): void;
  setShowSessionSendQueue(value: boolean): void;
  setShowSessionActivities(value: boolean): void;
  setShowSessionTurnScrubber(value: boolean): void;
  setAssistantName(name: string): void;
  setAssistantAvatarPreset(preset: AssistantAvatarPreset): void;
  setCustomAssistantAvatar(dataUri: string | null): void;
  resetAssistantIdentity(): void;
  setTerminalTheme(theme: TerminalThemeId): void;
  setTerminalFontSize(size: TerminalFontSizeId): void;
  setTerminalCursorStyle(style: TerminalCursorStyle): void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function parseSettings(raw: string | null, hasCustomAvatar: boolean): AppearanceSettings {
  if (raw === null) return DEFAULT_SETTINGS;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return DEFAULT_SETTINGS;
    const record = parsed as Record<string, unknown>;
    const mode = record.mode;
    const fontScale = record.fontScale;
    const {
      simplifiedShadows,
      showSessionGoal,
      showSessionSendQueue,
      showSessionActivities,
      showSessionTurnScrubber,
      assistantName,
      assistantAvatarPreset,
    } = record;
    return {
      mode: mode === "light" || mode === "dark" || mode === "system" ? mode : DEFAULT_SETTINGS.mode,
      fontScale:
        fontScale === "small" || fontScale === "standard" || fontScale === "large"
          ? fontScale
          : DEFAULT_SETTINGS.fontScale,
      chatZoom: chatZoomPercent(record.chatZoom),
      haptics: typeof record.haptics === "boolean" ? record.haptics : DEFAULT_SETTINGS.haptics,
      simplifiedShadows: typeof simplifiedShadows === "boolean" ? simplifiedShadows : DEFAULT_SETTINGS.simplifiedShadows,
      showSessionGoal: typeof showSessionGoal === "boolean" ? showSessionGoal : DEFAULT_SETTINGS.showSessionGoal,
      showSessionSendQueue: typeof showSessionSendQueue === "boolean" ? showSessionSendQueue : DEFAULT_SETTINGS.showSessionSendQueue,
      showSessionActivities: typeof showSessionActivities === "boolean" ? showSessionActivities : DEFAULT_SETTINGS.showSessionActivities,
      showSessionTurnScrubber: typeof showSessionTurnScrubber === "boolean" ? showSessionTurnScrubber : DEFAULT_SETTINGS.showSessionTurnScrubber,
      assistantName: normalizeAssistantName(assistantName),
      assistantAvatarPreset: normalizeAvatarPreset(assistantAvatarPreset, hasCustomAvatar),
      terminalTheme: normalizeTerminalTheme(record.terminalTheme),
      terminalFontSize: normalizeTerminalFontSize(record.terminalFontSize),
      terminalCursorStyle: normalizeTerminalCursorStyle(record.terminalCursorStyle),
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export interface ThemeProviderProps {
  settingsStore: KeyValueStore;
  children: ReactNode;
}

export function ThemeProvider({ settingsStore, children }: ThemeProviderProps) {
  const systemScheme = useColorScheme();
  const [settings, setSettings] = useState<AppearanceSettings>(DEFAULT_SETTINGS);
  const [assistantAvatarUri, setAssistantAvatarUri] = useState<string | null>(null);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [systemMotion, setSystemMotion] = useState<boolean>();
  const [foreground, setForeground] = useState(() => AppState.currentState === "active");
  const currentSettings = useRef<AppearanceSettings>(DEFAULT_SETTINGS);
  const avatarUriRef = useRef<string | null>(null);
  const loadedStore = useRef<KeyValueStore | null>(null);
  const pendingWrite = useRef(Promise.resolve());

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      settingsStore.get(SETTINGS_STORAGE_KEY),
      settingsStore.get(SETTINGS_AVATAR_STORAGE_KEY).catch(() => null),
    ])
      .then(([raw, rawAvatar]) => {
        if (cancelled) return;
        const validAvatar = isValidAvatarDataUri(rawAvatar) ? rawAvatar : null;
        const next = parseSettings(raw, validAvatar !== null);
        avatarUriRef.current = validAvatar;
        currentSettings.current = next;
        setAssistantAvatarUri(validAvatar);
        setSettings(next);
        loadedStore.current = settingsStore;
        setSettingsLoaded(true);
      })
      .catch(() => {
        if (cancelled) return;
        loadedStore.current = settingsStore;
        setSettingsLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [settingsStore]);

  useEffect(() => {
    let cancelled = false;
    // A preference change can arrive before the initial asynchronous read.
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", setSystemMotion);
    const app = AppState.addEventListener("change", next => setForeground(next === "active"));
    setForeground(AppState.currentState === "active");
    void AccessibilityInfo.isReduceMotionEnabled().catch(() => true).then(value => {
      if (!cancelled) setSystemMotion(current => current ?? value);
    });
    return () => {
      cancelled = true;
      subscription.remove();
      app.remove();
    };
  }, []);

  useEffect(() => {
    if (!settingsLoaded) return;
    try {
      // Preserve the three-state preference: system must clear the app override.
      // The native main queue serializes writes when the user changes modes quickly.
      void getNativeModule().syncSplashTheme(settings.mode).catch(() => undefined);
    } catch {
      // Expo Go / preview hosts do not expose the local Android module.
    }
  }, [settingsLoaded, settings.mode]);

  const update = useCallback(
    (patch: Partial<AppearanceSettings>) => {
      if (loadedStore.current !== settingsStore) return;
      const next = { ...currentSettings.current, ...patch };
      currentSettings.current = next;
      setSettings(next);
      // Store complete snapshots in order so rapid changes retain every preference.
      pendingWrite.current = pendingWrite.current
        .then(() => settingsStore.set(SETTINGS_STORAGE_KEY, JSON.stringify(next)))
        .catch(() => undefined);
    },
    [settingsStore],
  );

  const setMode = useCallback((mode: ThemeMode) => update({ mode }), [update]);
  const setFontScale = useCallback((fontScale: FontScaleName) => update({ fontScale }), [update]);
  const setChatZoom = useCallback((percent: number) => update({ chatZoom: chatZoomPercent(percent) }), [update]);
  const setHaptics = useCallback((haptics: boolean) => update({ haptics }), [update]);
  const setSimplifiedShadows = useCallback(
    (simplifiedShadows: boolean) => update({ simplifiedShadows }),
    [update],
  );

  const setShowSessionGoal = useCallback((showSessionGoal: boolean) => update({ showSessionGoal }), [update]);
  const setShowSessionSendQueue = useCallback((showSessionSendQueue: boolean) => update({ showSessionSendQueue }), [update]);
  const setShowSessionActivities = useCallback((showSessionActivities: boolean) => update({ showSessionActivities }), [update]);
  const setShowSessionTurnScrubber = useCallback(
    (showSessionTurnScrubber: boolean) => update({ showSessionTurnScrubber }),
    [update],
  );
  const setAssistantName = useCallback(
    (name: string) => update({ assistantName: normalizeAssistantName(name) }),
    [update],
  );
  const setAssistantAvatarPreset = useCallback(
    (preset: AssistantAvatarPreset) =>
      update({ assistantAvatarPreset: normalizeAvatarPreset(preset, avatarUriRef.current !== null) }),
    [update],
  );
  const setCustomAssistantAvatar = useCallback(
    (dataUri: string | null) => {
      if (loadedStore.current !== settingsStore) return;
      if (dataUri !== null && !isValidAvatarDataUri(dataUri)) return;
      avatarUriRef.current = dataUri;
      setAssistantAvatarUri(dataUri);
      pendingWrite.current = pendingWrite.current
        .then(() =>
          dataUri === null
            ? settingsStore.delete(SETTINGS_AVATAR_STORAGE_KEY)
            : settingsStore.set(SETTINGS_AVATAR_STORAGE_KEY, dataUri),
        )
        .catch(() => undefined);
      if (dataUri !== null) {
        update({ assistantAvatarPreset: "custom" });
      } else if (currentSettings.current.assistantAvatarPreset === "custom") {
        update({ assistantAvatarPreset: DEFAULT_AVATAR_PRESET });
      }
    },
    [settingsStore, update],
  );
  const resetAssistantIdentity = useCallback(() => {
    if (loadedStore.current !== settingsStore) return;
    avatarUriRef.current = null;
    setAssistantAvatarUri(null);
    pendingWrite.current = pendingWrite.current
      .then(() => settingsStore.delete(SETTINGS_AVATAR_STORAGE_KEY))
      .catch(() => undefined);
    update({ assistantName: "", assistantAvatarPreset: DEFAULT_AVATAR_PRESET });
  }, [settingsStore, update]);
  const setTerminalTheme = useCallback(
    (terminalTheme: TerminalThemeId) => update({ terminalTheme: normalizeTerminalTheme(terminalTheme) }),
    [update],
  );
  const setTerminalFontSize = useCallback(
    (terminalFontSize: TerminalFontSizeId) => update({ terminalFontSize: normalizeTerminalFontSize(terminalFontSize) }),
    [update],
  );
  const setTerminalCursorStyle = useCallback(
    (terminalCursorStyle: TerminalCursorStyle) => update({ terminalCursorStyle: normalizeTerminalCursorStyle(terminalCursorStyle) }),
    [update],
  );

  const resolvedScheme: ResolvedScheme =
    settings.mode === "light" ? "light" : settings.mode === "dark" ? "dark" : systemScheme === "dark" ? "dark" : "light";

  const systemReduceMotion = systemMotion === true;
  const motionReady = settingsLoaded && systemMotion !== undefined;
  const reduceMotion = !motionReady || systemReduceMotion || settings.simplifiedShadows;

  const value = useMemo<ThemeContextValue>(
    () => ({
      settings,
      assistantAvatarUri,
      resolvedScheme,
      reduceMotion,
      systemReduceMotion,
      motionReady,
      motionPaused: reduceMotion || !foreground,
      settingsLoaded,
      setMode,
      setFontScale,
      setChatZoom,
      setHaptics,
      setSimplifiedShadows,
      setShowSessionGoal,
      setShowSessionSendQueue,
      setShowSessionActivities,
      setShowSessionTurnScrubber,
      setAssistantName,
      setAssistantAvatarPreset,
      setCustomAssistantAvatar,
      resetAssistantIdentity,
      setTerminalTheme,
      setTerminalFontSize,
      setTerminalCursorStyle,
    }),
    [
      settings,
      assistantAvatarUri,
      resolvedScheme,
      reduceMotion,
      systemReduceMotion,
      motionReady,
      foreground,
      settingsLoaded,
      setMode,
      setFontScale,
      setChatZoom,
      setHaptics,
      setSimplifiedShadows,
      setShowSessionGoal,
      setShowSessionSendQueue,
      setShowSessionActivities,
      setShowSessionTurnScrubber,
      setAssistantName,
      setAssistantAvatarPreset,
      setCustomAssistantAvatar,
      resetAssistantIdentity,
      setTerminalTheme,
      setTerminalFontSize,
      setTerminalCursorStyle,
    ],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const value = useContext(ThemeContext);
  if (value === null) throw new Error("useTheme() requires <ThemeProvider>");
  return value;
}
