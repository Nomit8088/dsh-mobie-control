export type AvatarAction = "greet" | "listen" | "think" | "celebrate";
export type AvatarExpression = "blink" | "thinking" | "happy";

export interface AvatarMotionRequest {
  readonly action: AvatarAction;
  readonly at: number;
}

export interface AvatarMotionProps {
  readonly idle?: boolean | undefined;
  readonly request?: AvatarMotionRequest | undefined;
}

export function requestAvatarMotion(action: AvatarAction): AvatarMotionRequest {
  return { action, at: Date.now() };
}

type AvatarPose = readonly [time: number, x: number, y: number, rotate: number, scaleX: number, scaleY: number];
type OpacityFrame = readonly [time: number, opacity: number];

interface AvatarMotionClip {
  readonly duration: number;
  readonly poses: readonly AvatarPose[];
  readonly expressions: Readonly<Partial<Record<AvatarExpression, readonly OpacityFrame[]>>>;
}

const rest = (t: number): AvatarPose => [t, 0, 0, 0, 1, 1];
const idleDelay = 5200;
const idleDuration = idleDelay + 4800;

// Translations are measured in the 256 px portrait coordinate system.
export const AVATAR_MOTION_CLIPS: Readonly<Record<AvatarAction | "idle", AvatarMotionClip>> = {
  idle: {
    duration: idleDuration,
    poses: [
      rest(0), rest(idleDelay),
      [idleDelay + 580, 0, -4, -1.3, 1, 1],
      [idleDelay + 1350, 0, -9, -2.2, 1, 1.018],
      [idleDelay + 2020, 0, -2, 1.3, 1, 1],
      [idleDelay + 2690, 0, 4, 1.9, 1, .99],
      [idleDelay + 3350, 0, 0, .8, 1, 1],
      [idleDelay + 3900, 0, -3, -.65, 1, 1], rest(idleDuration),
    ],
    expressions: {
      blink: [[0, 0], [idleDelay + 1100, 0], [idleDelay + 1140, 1], [idleDelay + 1215, 1], [idleDelay + 1275, 0],
        [idleDelay + 3440, 0], [idleDelay + 3475, 1], [idleDelay + 3530, 1], [idleDelay + 3590, 0], [idleDuration, 0]],
    },
  },
  greet: {
    duration: 1200,
    poses: [rest(0), rest(120), [295, 0, -5, 2.2, 1, 1.025], [555, -3, 18, -7.3, 1.047, .89],
      [690, -3, 16, -7, 1.045, .90], [940, 0, -4, 2.7, 1, 1.02], rest(1200)],
    expressions: { blink: [[0, 0], [390, 0], [510, 1], [685, 1], [810, 0], [1200, 0]] },
  },
  listen: {
    duration: 620,
    poses: [rest(0), [180, 0, 5, -4, 1.012, .987], [350, 1, 3, -3, 1, 1], rest(620)],
    expressions: { blink: [[0, 0], [120, 0], [165, 1], [225, 1], [285, 0], [620, 0]] },
  },
  think: {
    duration: 2620,
    poses: [rest(0), rest(140), [480, 5, -2, 5.3, 1, 1], [840, 9, -7, 12.5, 1, 1],
      [1420, 9, -6, 11.5, 1, 1], [1730, 7, -7, 10, 1, 1], [2020, 7, -6, 9, 1, 1],
      [2420, -1, 1, -2, 1, 1], rest(2620)],
    expressions: {
      thinking: [[0, 0], [300, 0], [610, 1], [2040, 1], [2270, 0], [2620, 0]],
      blink: [[0, 0], [2260, 0], [2320, 1], [2380, 1], [2450, 0], [2620, 0]],
    },
  },
  celebrate: {
    duration: 1360,
    poses: [rest(0), rest(140), [430, 0, 12, -4, 1.072, .88], [650, 0, -23, 5, .985, 1.03],
      [770, 0, -18, 6, .985, 1.02], [950, 0, 9, -3, 1.065, .90], [1130, 0, -7, 1.8, 1, 1.03], rest(1360)],
    expressions: { happy: [[0, 0], [425, 0], [620, 1], [935, 1], [1130, 0], [1360, 0]] },
  },
};

export interface ChatAvatarSignals {
  readonly idle: boolean;
  readonly composing?: boolean | undefined;
  readonly thinking?: boolean | undefined;
  /** An authoritative success reported by the active conversation. */
  readonly completedTurnId?: string | null | undefined;
}

export function chatAvatarAction(before: ChatAvatarSignals, after: ChatAvatarSignals): AvatarAction | undefined {
  if (after.completedTurnId != null && after.completedTurnId !== before.completedTurnId) {
    return "celebrate";
  }
  if (after.thinking && !before.thinking) return "think";
  if (after.idle && !after.thinking && after.composing && !before.composing) return "listen";
}
