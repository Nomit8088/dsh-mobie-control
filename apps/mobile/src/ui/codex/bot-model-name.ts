import type { ControlModelOption, ModelSelection } from "@dsh-mobile/protocol";

export interface BotModelName {
  /** Last path segment, e.g. `gpt-6.2-sol` for `magpie/codex/gpt-6.2-sol`. */
  readonly name: string;
  /** Text before the last segment, e.g. `magpie/codex`. Empty when the id has no vendor prefix. */
  readonly provider: string;
}

/**
 * Split a Bot model id into the short name shown to people and its provider prefix.
 * The full id stays the value sent to the runtime; this is display only.
 */
export function botModelName(modelId: string): BotModelName {
  const cut = modelId.lastIndexOf("/");
  if (cut <= 0 || cut === modelId.length - 1) return { name: modelId, provider: "" };
  return { name: modelId.slice(cut + 1), provider: modelId.slice(0, cut) };
}

export function botModelOption(modelId: string, efforts?: readonly string[]): ControlModelOption {
  const { name, provider } = botModelName(modelId);
  return {
    id: modelId,
    provider,
    model: modelId,
    label: name,
    ...(efforts !== undefined && efforts.length > 0 ? { reasoningEfforts: [...efforts] } : {}),
  };
}

export function botModelSelection(modelId: string, reasoningEffort?: string | null): ModelSelection {
  return {
    provider: botModelName(modelId).provider,
    model: modelId,
    ...(reasoningEffort ? { reasoningEffort } : {}),
  };
}
