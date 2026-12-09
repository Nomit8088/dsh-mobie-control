/**
 * Rules for the single creation entry: the home "+" and the 「个人 Bot | 群聊」 create screen.
 * Zero React Native imports so `node --test` exercises them directly.
 */
import { BOT_GROUP_MIN_BOTS } from "@dsh-mobile/protocol";
import type { BotGroupsSnapshot } from "../../store/bot-group-store.ts";
import { canCreatePersonalBot, type BotStoreSnapshot } from "../../store/bot-store.ts";
import { personalBotError } from "./personal-bot-view.ts";

type PersonalSnapshot = BotStoreSnapshot["personal"];

export type BotCreateTab = "personal" | "group";

export interface BotCreateOptions {
  /** A personal Bot can be submitted now, or a pending request can be resumed. */
  readonly personal: boolean;
  /** The account has a personal Bot surface, even if creation is blocked (quota, permission, error). */
  readonly personalAccess: boolean;
  readonly createIntent: boolean;
  /** Some node offers at least `BOT_GROUP_MIN_BOTS` ready personal Bots. */
  readonly personalGroup: boolean;
  /** Group chat is enabled on some node, even without enough Bots for a personal group. */
  readonly personalGroupFeature: boolean;
  readonly sharedGroup: boolean;
  readonly joinShared: boolean;
}

/** `groups` must be null when its scope does not belong to the current route. */
export function botCreateOptions(
  personal: PersonalSnapshot | null | undefined,
  groups: Pick<BotGroupsSnapshot, "scope" | "nodes" | "canCreateShared" | "canJoinShared"> | null | undefined,
): BotCreateOptions {
  const createIntent = Boolean(personal?.createIntent);
  const scoped = groups != null && groups.scope !== null;
  return {
    personal: Boolean(personal && (createIntent || canCreatePersonalBot(personal))),
    personalAccess: Boolean(personal && personal.scope !== null && personal.status !== "unsupported"),
    createIntent,
    personalGroup: scoped && groups.nodes.some(node => node.candidates.length >= BOT_GROUP_MIN_BOTS),
    personalGroupFeature: scoped && groups.nodes.length > 0,
    sharedGroup: scoped && groups.canCreateShared,
    joinShared: scoped && groups.canJoinShared,
  };
}

export function hasGroupCreateAction(options: BotCreateOptions): boolean {
  return options.personalGroup || options.sharedGroup || options.joinShared;
}

/** The home "+" is the single entry while any create or join path exists; otherwise the header keeps its refresh button. */
export function showsHomeCreateButton(options: BotCreateOptions): boolean {
  return options.personal || hasGroupCreateAction(options);
}

export function homeCreateButtonLabel(options: BotCreateOptions): string {
  if (options.createIntent) return "继续创建个人 Bot";
  if (!hasGroupCreateAction(options)) return "创建个人 Bot";
  return options.personal ? "创建 Bot 或群聊" : "新建或加入群聊";
}

export interface BotCreateLayout {
  readonly initialTab: BotCreateTab;
  readonly showToggle: boolean;
  /** False when the personal tab shows the blocking reason instead of the form. */
  readonly personalForm: boolean;
}

export function botCreateLayout(options: BotCreateOptions): BotCreateLayout {
  const groupSide = hasGroupCreateAction(options) || options.personalGroupFeature;
  const personalSide = options.personal || options.personalAccess;
  return {
    initialTab: options.personal || !groupSide ? "personal" : "group",
    showToggle: personalSide && groupSide,
    // Without a group alternative the screen keeps its original form plus inline reason.
    personalForm: options.personal || !groupSide,
  };
}

/** The visible tab: the user's choice while both sides exist, otherwise the only side left. */
export function botCreateTab(layout: BotCreateLayout, chosen: BotCreateTab): BotCreateTab {
  return layout.showToggle ? chosen : layout.initialTab;
}

export function personalCreateBlockedReason(personal: PersonalSnapshot): string {
  if (personal.scope === null || personal.status === "unsupported") return "当前账号未开通个人 Bot。";
  if (personal.journalError) return "暂时无法读取本机的创建记录。";
  if (personal.error) return personalBotError(personal.error);
  if (personal.refreshing || personal.status === "idle") return "正在核对创建资格…";
  const creation = personal.directory?.creation;
  if (!creation) return "当前账号未开通个人 Bot 创建权限。";
  if (creation.limit > 0 && creation.used >= creation.limit) return `个人 Bot 名额已满（${creation.used}/${creation.limit}）。`;
  return "当前暂无可用的创建名额。";
}

export function personalGroupBlockedReason(options: BotCreateOptions): string | null {
  if (options.personalGroup) return null;
  return options.personalGroupFeature
    ? `同一节点上至少需要 ${BOT_GROUP_MIN_BOTS} 个就绪的个人 Bot`
    : "暂无支持群聊的 Bot 节点";
}
