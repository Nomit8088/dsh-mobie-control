import type { DeliverableTarget, ImageMediaType, SessionJob, SessionRecord, SessionSubagent } from "@dsh-mobile/protocol";
import type { DraftAttachment } from "../../attachments/types.ts";
import type { ChatAttachmentView } from "../../contracts/chat.ts";
import type { PlatformBusinessState, PlatformBusinessStore } from "../../store/platform-business.ts";
import type { JobOutputBuffer } from "../../ui/codex/activity-helpers.ts";

export const DRAFT_LIMIT = 4000;

export type Pending = PlatformBusinessState["pending"][number];
export type RunAction = (action: () => Promise<string | void>, fallback?: string) => void;
export type Draft = { text: string; attachments: DraftAttachment[]; skill?: string | undefined };
export type BasicSheet = "session" | "more" | "plan" | "queue" | "activity" | "fork" | "job-output" | "subagent-history" | "plugins" | "files" | "preview" | "attachments" | "tool" | "reasoning" | "send-options" | "workspace-tree" | "dev-preview";
export type Sheet = BasicSheet | "commands" | "model" | "permission" | "preset";
export type ModelView = Awaited<ReturnType<PlatformBusinessStore["loadSessionModel"]>>;
export type LoadState = { loading?: boolean; error?: string };
export type FileSelection = DeliverableTarget & { mode: "preview" | "download"; fromList: boolean };
export type FileFailure = { message: string; retry?: boolean; download?: boolean };
export type JobDetailState = { job: SessionJob; buffer: JobOutputBuffer | null; loading: boolean; error?: string | undefined; autoRefresh: boolean };

export type SubagentDetailState = {
  subagent: SessionSubagent;
  records: readonly SessionRecord[];
  cursor: number | null;
  hasMore: boolean;
  truncated: boolean;
  loading: boolean;
  loadingOlder: boolean;
  error?: string | undefined;
};

export type ImagePreviewState = {
  attachment: ChatAttachmentView;
  loading: boolean;
  file?: { name: string; mediaType: ImageMediaType; bytes: Uint8Array; width: number; height: number } | undefined;
  error?: { message: string; retry?: boolean } | undefined;
};

export const sheetTitles: Record<BasicSheet, string> = {
  session: "会话详情", more: "更多操作", plan: "计划", queue: "发送队列", activity: "子代理与后台任务", fork: "从此轮分叉", "job-output": "后台任务输出", "subagent-history": "子代理记录",
  plugins: "插件交互", files: "交付文件", preview: "文件预览",
  attachments: "添加附件", tool: "工具调用", reasoning: "思考过程", "send-options": "发送选项", "workspace-tree": "工作区文件", "dev-preview": "本地网页预览",
};
