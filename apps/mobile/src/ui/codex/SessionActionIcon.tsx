import { GoalIcon, PauseIcon, PencilIcon, PersonGroupIcon, PlayIcon, QueueIcon, TerminalPromptIcon, TrashIcon } from "./icons.tsx";

const actions = {
  edit: PencilIcon, delete: TrashIcon, pause: PauseIcon, resume: PlayIcon,
  queue: QueueIcon, goal: GoalIcon, activity: PersonGroupIcon, terminal: TerminalPromptIcon,
};

export function SessionActionIcon({ kind, color }: { kind: keyof typeof actions; color?: string }) {
  const Icon = actions[kind];
  return <Icon size={18} color={color} />;
}
