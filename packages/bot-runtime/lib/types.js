/** Core version and runtime scope types for @dsh-mobile/bot-runtime. */
import { botAgentId, botMainThreadId, botResourceId, } from "@dsh-mobile/protocol";
import packageMetadata from "../package.json" with { type: "json" };
export const BOT_RUNTIME_VERSION = packageMetadata.version;
export { botAgentId, botMainThreadId, botResourceId };
