import type { DeliverableTarget, ImageMediaType } from "@dsh-mobile/protocol";
import type { DraftAttachment } from "../../attachments/types.ts";
import type { ChatQuote } from "../../chat/quote-cards.ts";
import type { ChatAttachmentView } from "../../contracts/chat.ts";
import type { PlatformBusinessState, PlatformBusinessStore } from "../../store/platform-business.ts";

export const DRAFT_LIMIT = 4000;

export type Pending = PlatformBusinessState["pending"][number];
export type RunAction = (action: () => Promise<string | void | { message: string; tone: "success" | "warn" | "info" }>, fallback?: string) => void;
export type Draft = { text: string; quotes?: ChatQuote[]; attachments: DraftAttachment[]; skill?: string | undefined };
export type BasicSheet = "session" | "more" | "plan" | "queue" | "fork" | "plugins" | "files" | "preview" | "attachments" | "tool" | "reasoning" | "send-options" | "workspace-tree" | "dev-preview";
export type Sheet = BasicSheet | "commands" | "model" | "permission" | "preset";
export type ModelView = Awaited<ReturnType<PlatformBusinessStore["loadSessionModel"]>>;
export type LoadState = { loading?: boolean; error?: string };
export type FileSelection = DeliverableTarget & { mode: "preview" | "download"; fromList: boolean };
export type FileFailure = { message: string; retry?: boolean; download?: boolean };
export type ImagePreviewState = {
  attachment: ChatAttachmentView;
  loading: boolean;
  file?: { name: string; mediaType: ImageMediaType; bytes: Uint8Array; width: number; height: number } | undefined;
  error?: { message: string; retry?: boolean } | undefined;
};

export const sheetTitles: Record<BasicSheet, string> = {
  session: "会话详情", more: "更多操作", plan: "计划", queue: "发送队列", fork: "从此轮分叉",
  plugins: "插件交互", files: "交付文件", preview: "文件预览",
  attachments: "添加附件", tool: "工具调用", reasoning: "思考过程", "send-options": "发送选项", "workspace-tree": "工作区文件", "dev-preview": "本地网页预览",
};
