/**
 * Whale-maid avatar states, ported from the desktop mascot's state machine.
 *
 * The mascot (`coucou/desktop/src/mochi/engine.ts`) drives the same face through
 * a table of `BotStateCfg` entries: each agent state picks an eye shape, a tint
 * colour, an optional badge, and a few motion flags (bounce / scan / breathe).
 * This module reproduces that mapping for the phone's much smaller surface, and
 * keeps it free of React so the choices can be unit tested.
 *
 * The desktop mascot animates a vector face (yaw/pitch/roll/tilt). The phone has
 * one static PNG per mood, so the same intent is expressed with rigid transforms
 * — enough to read "busy", "looking around", "nudging you". Motions, their
 * rhythm and their amplitude all live in the data below, because the HTML preview
 * cannot import this module (it is serialised into a page) and would otherwise
 * drift from the device.
 *
 * The PNGs live in `assets/brand/`; {@link avatarStateFor} only decides which one
 * to show and how to move it.
 */

/** Agent states the avatar can express, mirroring the desktop mascot's set. */
export type AvatarMood =
  | "idle"
  | "working"
  | "thinking"
  | "searching"
  | "approval"
  | "question"
  | "error"
  | "finished"
  | "sleeping";

/** Badge kinds the desktop mascot draws above the head. */
export type AvatarBadge = "dots" | "bang" | "question" | "dot" | null;

/**
 * How the avatar moves.
 *
 * Rhythm carries meaning, so periods differ by urgency: an approval nudge is fast
 * and clipped, steady work breathes gently, sleep is very slow. A wrong-looking
 * idle would read as a rendering bug, which is why `none` exists at all.
 */
export type AvatarMotionKind =
  /** Held perfectly still. */
  | "none"
  /** Slow scale pulse: alive but quiet. */
  | "breathe"
  /** Repeated lift: "hey, look at me". */
  | "bounce"
  /** Left-to-right sweep: scanning. */
  | "scan"
  /** Head sway: puzzled / considering. */
  | "tilt"
  /** Quick shudder: something went wrong. */
  | "shake"
  /** One short pop: just finished. */
  | "pop";

export interface AvatarMotion {
  kind: AvatarMotionKind;
  /** Full cycle in ms. */
  period: number;
  /**
   * Size fraction for translate/scale (0.05 = 5% of the diameter), or degrees
   * for `tilt`. Kept small on purpose: this renders dozens of times in a list,
   * and the desktop's big gestures belong in a notch, not a scrolling feed.
   */
  amplitude: number;
}

export interface AvatarState {
  mood: AvatarMood;
  /** Accent colour for the ring, badge and any progress dot. */
  accent: string;
  badge: AvatarBadge;
  /** How the artwork moves for this mood. */
  motion: AvatarMotion;
  /** Short Chinese label for accessibility and captions. */
  label: string;
}

/**
 * Motion per mood.
 *
 * Every mood moves, so a still avatar never looks broken — but the amount stays
 * within a few percent. `finished` pops once per cycle rather than looping a
 * big hop, because a permanent celebration in a list would be exhausting.
 */
export const AVATAR_MOTION: Record<AvatarMood, AvatarMotion> = {
  // Idle still breathes, but faster than sleep: "waiting" is awake, "offline" is
  // asleep. Making idle the slowest would invert the two.
  idle: { kind: "breathe", period: 3600, amplitude: 0.015 },
  working: { kind: "breathe", period: 2400, amplitude: 0.035 },
  thinking: { kind: "breathe", period: 3200, amplitude: 0.025 },
  searching: { kind: "scan", period: 2600, amplitude: 0.05 },
  approval: { kind: "bounce", period: 1400, amplitude: 0.07 },
  question: { kind: "tilt", period: 2800, amplitude: 5 },
  error: { kind: "shake", period: 1600, amplitude: 0.03 },
  finished: { kind: "pop", period: 1200, amplitude: 0.09 },
  sleeping: { kind: "breathe", period: 6000, amplitude: 0.03 },
};

/**
 * Accent colours. They echo the mascot's `C` table but are tuned to stay legible
 * on both the pure-black dark canvas and the white light canvas.
 */
const ACCENT = {
  idle: "#8A8A93",
  working: "#3B9EFF",
  thinking: "#8B5CF6",
  searching: "#6363F2",
  approval: "#F5A524",
  question: "#21D3EE",
  error: "#F5515E",
  finished: "#34D399",
  sleeping: "#94A1B8",
} as const;

/**
 * State → presentation. Mirrors `BOT_STATES` in the desktop engine, minus the
 * eye-shape detail: a static avatar cannot swap eyes, so the mood is carried by
 * colour, badge and motion instead.
 */
export const AVATAR_STATES: Record<AvatarMood, AvatarState> = {
  idle: {
    mood: "idle",
    accent: ACCENT.idle,
    badge: null,
    motion: AVATAR_MOTION.idle,
    label: "空闲",
  },
  working: {
    mood: "working",
    accent: ACCENT.working,
    badge: "dots",
    motion: AVATAR_MOTION.working,
    label: "正在处理",
  },
  thinking: {
    mood: "thinking",
    accent: ACCENT.thinking,
    badge: "dots",
    motion: AVATAR_MOTION.thinking,
    label: "正在思考",
  },
  searching: {
    mood: "searching",
    accent: ACCENT.searching,
    badge: "dots",
    motion: AVATAR_MOTION.searching,
    label: "正在检索",
  },
  approval: {
    mood: "approval",
    accent: ACCENT.approval,
    badge: "bang",
    motion: AVATAR_MOTION.approval,
    label: "等待你确认",
  },
  question: {
    mood: "question",
    accent: ACCENT.question,
    badge: "question",
    motion: AVATAR_MOTION.question,
    label: "有提问待回答",
  },
  error: {
    mood: "error",
    accent: ACCENT.error,
    badge: "dot",
    motion: AVATAR_MOTION.error,
    label: "出错了",
  },
  finished: {
    mood: "finished",
    accent: ACCENT.finished,
    badge: "dot",
    motion: AVATAR_MOTION.finished,
    label: "已完成",
  },
  sleeping: {
    mood: "sleeping",
    accent: ACCENT.sleeping,
    badge: null,
    motion: AVATAR_MOTION.sleeping,
    label: "电脑未连接",
  },
};

/** Everything the avatar needs to know about the phone's current situation. */
export interface AvatarSignals {
  /** The host link is ready. */
  online: boolean;
  /** An approval or question is waiting for the user. */
  pendingKinds?: ReadonlyArray<"approval" | "question">;
  /** The agent is producing output right now. */
  streaming?: boolean;
  /** The agent is reasoning rather than writing. */
  reasoning?: boolean;
  /** The agent is running a tool that reads or searches. */
  searching?: boolean;
  /** The most recent turn ended in an error. */
  failed?: boolean;
  /** The most recent turn finished and nothing is running. */
  finished?: boolean;
}

/**
 * Precedence rules, most specific first.
 *
 * This list — not the code that walks it — is the contract. The HTML preview is
 * serialised into a page and cannot import this module, so it receives the rules
 * as data and walks the same list; `ui.brand-avatar.test.mjs` proves the two walks
 * agree for every signal combination.
 */
export type AvatarRuleSignal =
  | "offline"
  | "pendingApproval"
  | "pendingQuestion"
  | "failed"
  | "searching"
  | "reasoning"
  | "streaming"
  | "finished"
  | "default";

export const AVATAR_RULES: ReadonlyArray<{ signal: AvatarRuleSignal; mood: AvatarMood }> = [
  { signal: "offline", mood: "sleeping" },
  { signal: "pendingApproval", mood: "approval" },
  { signal: "pendingQuestion", mood: "question" },
  { signal: "failed", mood: "error" },
  { signal: "searching", mood: "searching" },
  { signal: "reasoning", mood: "thinking" },
  { signal: "streaming", mood: "working" },
  { signal: "finished", mood: "finished" },
  { signal: "default", mood: "idle" },
];

/** Every signal a rule can test, resolved to a boolean. */
export function avatarSignalsOf(
  signals: AvatarSignals,
): Record<Exclude<AvatarRuleSignal, "default">, boolean> {
  const pending = signals.pendingKinds ?? [];
  return {
    offline: !signals.online,
    pendingApproval: pending.includes("approval"),
    pendingQuestion: pending.includes("question"),
    failed: signals.failed === true,
    searching: signals.searching === true,
    reasoning: signals.reasoning === true,
    streaming: signals.streaming === true,
    finished: signals.finished === true,
  };
}

/**
 * Walk the shared rule list with an already-boolean signal map.
 *
 * Both the app (`avatarStateFor`) and the serialised HTML preview walk through
 * this function, so the precedence can only be defined once.
 */
export function avatarMoodFromSignals(
  signals: Record<Exclude<AvatarRuleSignal, "default">, boolean>,
): AvatarMood {
  for (const rule of AVATAR_RULES) {
    if (rule.signal === "default") return rule.mood;
    if (signals[rule.signal]) return rule.mood;
  }
  return "idle";
}

/**
 * Resolve one avatar state from the phone's situation.
 *
 * Being offline outranks everything (nothing else can be true from the phone's
 * point of view), then anything that needs the user, then liveness, then the
 * last known outcome, then idle.
 */
export function avatarStateFor(signals: AvatarSignals): AvatarState {
  return AVATAR_STATES[avatarMoodFromSignals(avatarSignalsOf(signals))];
}

/**
 * Badge copy for the state, or `undefined` when the badge needs no text.
 * The desktop mascot draws shapes only; the phone adds a word because a 16 px
 * glyph alone is ambiguous at arm's length.
 */
export function badgeLabel(state: AvatarState): string | undefined {
  switch (state.badge) {
    case "bang":
      return "!";
    case "question":
      return "?";
    case "dots":
      return "···";
    case "dot":
      return undefined;
    default:
      return undefined;
  }
}

/** Loop period for the state's motion, or `undefined` when it is held still. */
export function motionPeriod(state: AvatarState): number | undefined {
  return state.motion.kind === "none" ? undefined : state.motion.period;
}
