# 2026-10-21 · 会话内子代理与后台任务查看

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

## 1. 元信息

用户要求实现 S19/S20，前端参考 ChatGPT 手机版并个性化调整，仅作用于会话页，首页与设置页不做本次 UI 改动。代码已随 `5aa6e04` 提交（与附件改动同提交：两者共享 protocol/bridge/store 文件与生成物，无法拆成各自可编译的提交）。

## 2. 完成范围

- 会话进度条下新增 44dp 紧凑「会话活动」入口，展示子代理/后台任务数量与运行中数量。
- 单一底部弹层内分栏查看，点条目进入详情，返回仍停留在主会话。
- 子代理：后代目录、层级/模式/真实活动状态、只读消息与工具记录、加载更早历史、刷新。
- 后台任务：当前会话精确归属列表、状态、非消费输出续读、保留缺口提示、二次确认停止。
- 空态、离线、旧插件能力缺失、读取失败、目录/输出截断均明确展示。

## 3. 代码入口

- `packages/mobile-protocol/src/activity.ts`：活动 DTO；`methods.ts` 四个 request/value 映射。
- `packages/dsh-mobile-bridge/src/activity.ts`：真实 DSH 适配；`bridge.ts` capability/dispatch/绑定检查。
- `apps/mobile/src/store/session-activity.ts`：按当前 host/session/generation 隔离的按需状态控制。
- `apps/mobile/src/ui/codex/SessionActivity.tsx`：独立展示组件。
- `apps/mobile/src/ui/codex/SessionActivityPanel.tsx`：仅会话页挂载、前台 5 秒刷新。
- `apps/mobile/src/ui/codex/activity-view-model.ts`：中文状态映射。
- `apps/mobile/src/screens/ChatScreen.tsx`：本次唯一修改的生产 screen。

## 4. 关键决策

复用中性灰、细分隔线、圆角底部面板、轻量胶囊切换；绿色仅作运行状态点，危险动作只在任务详情里出现。详情不导航到另一个活动会话、不替换父会话订阅。数据读写由既有 AppClient/store 边界提供，首页和设置不新增轮询。

## 5. 真实接口核实

对照已安装 DSH 包声明与实现：

- `dsh-subagent`：`listDescendants(rootSessionId)` 返回后代及 `parentId/depth`。
- `dsh-api-session-controller`：子代理地址可由 `follow` 临时观察 snapshot，再 `page` 固定水位分页；子代理地址不执行主会话 promote。每次读取均校验目录归属并在 finally abort/return 释放观察。
- `dsh-jobs-local`：`list(caller)` 原本可能包含 unowned jobs；桥接额外要求 `owner === sessionId`。`readAt(id, from, caller)` 不改变模型消费游标；`kill` 返回请求受理状态。

## 6. 正确性边界

- `inactive` 显示「当前空闲」，不伪装成功；external/诊断条目不尝试激活或读取本地历史。
- Job 停止请求已发送不立即标已停止，等后续观测真实终态。
- 输出 from/next 是 UTF-8 字节偏移；字符串和 JSON 实际帧大小均有界；App 累积最多约 128K 字符/512 chunks，丢弃旧输出有标记。
- 子代理分页和刷新按原始 seq 合并并重放 reducer，保留旧页且不复活 compaction 替换的消息；跨整窗缺口时重置最新窗口并提示截断，可继续向前分页恢复。
- 主机/会话切换、断开、详情关闭与 dispose 均使旧请求失效。

## 7. 自动化验证

- `pnpm run typecheck:mobile`：通过。
- 协议 build 与 bridge build 类型检查：通过。
- `node --test apps/mobile/test/*.test.mjs`：315/315 通过（新增活动数据 11 项、状态映射 4 项）。
- `node --test packages/dsh-mobile-bridge/test/*.test.mjs packages/mobile-protocol/test/*.test.mjs`：138/138 通过（新增 bridge 活动 15 项）。
- 覆盖跨会话拒绝、无归属 job 排除、撤销绑定、可选服务降级、UTF-8 偏移/限幅、snapshot 释放、旧响应隔离、分页与压缩重放。

## 8. UI 验证与限制

Android API 36 现有模拟器，以临时 fixture 运行真实 RN 活动组件。截图保存 `.tmp/session-activity/`。该验证使用测试数据，不能当作真实 DSH 端到端证明。已有单测含真实 Bridge dispatch 和 AppClient RPC facade；本轮未声称真实手机跨网络全链路验收。

预览曾被 node_modules 下 `.ignored_*` 旧依赖目录的 Metro 文件监听崩溃打断；临时排除用于截图，生产预览配置和入口在验证后恢复。未修改已安装 DSH 或 3080 GUI。

## 9. 使用与起手步骤

更新电脑端 bridge 与 App JS 后，进入会话，点击进度条下「会话活动」。旧插件不支持时页面给出提示。先看子代理/后台任务列表，点击条目看对话或输出；后台任务详情的「停止此任务」需二次确认。

## 10. 未完成与进程

未生成新的 release APK，需另行构建安装；未部署或重启用户当前 DSH。物理手机的弱网/Doze 与外网全链路仍待设备验收。临时截图入口在验证后移除，临时 Metro 关闭，保留既有模拟器与 3080。
