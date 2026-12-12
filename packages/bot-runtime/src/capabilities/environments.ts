import { createTool } from "@mastra/core/tools";
import { BOT_CAP_DSH_DISPATCH, BOT_CAP_MANAGED_SKILLS } from "@dsh-mobile/protocol";
import { z } from "zod";
import type { BotSessionActor } from "../admission.ts";
import type { BotPlatformSync } from "../platform-sync.ts";
import type { BotToolMap } from "./registry.ts";

const filter = z.strictObject({
  hostId: z.string().regex(/^h_[0-9a-f]{32}$/u),
  projectId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/u).optional(),
  cursor: z.string().regex(/^[0-9a-f]{64}$/u).optional(),
  limit: z.number().int().min(1).max(50).optional(),
});

export function createEnvironmentTools(session: BotSessionActor, signal: AbortSignal,
  list: BotPlatformSync["listEnvironments"]): BotToolMap {
  const { context } = session;
  if (session.groupScope || !context.managedSkillSpaceId || !context.dshDispatch
    || !context.negotiatedCaps.includes(BOT_CAP_DSH_DISPATCH) || !context.negotiatedCaps.includes(BOT_CAP_MANAGED_SKILLS)) return {};
  return {
    bot_dsh_environments: createTool({
      id: "bot_dsh_environments", requireApproval: false, inputSchema: filter,
      description: "Read Gateway project versions, missing checks and readiness on one granted host. This never contacts the computer. Readiness does not grant execution or prove tests passed.",
      execute: args => list(session, args, signal),
    }),
  };
}
