# 05 App 任务交互与原文直通

[总体设计](00-总体架构与产品设计.md) · P4 · 目标设计

## 需求功能简述

用户可在主聊天安排多个任务、处理待办，进入单个任务与 DSH 连续对话，再用 Android 返回手势回到 Bot。离开页面不会停止任务。用户在电脑上直接创建的会话，只有明确接续后才加入任务中心。Bot 与工作台引用同一份会话、问题和处理结果。

## 详细设计

#### 关键模块的细节设计(表结构说明/数据字典等)

现有 [Bot 聊天](../../../apps/mobile/src/screens/BotChatScreen.tsx)可以展示调度回执，[导航层](../../../apps/mobile/src/screens/AppNavigator.tsx)按当前登记和话题打开工作台。[工作台通知](../../../apps/mobile/src/store/platform-business.ts)已在显示前复核待办。[Bridge 待办](../../../packages/dsh-mobile-bridge/src/pending.ts)的 Bot 快照只有会话 ID 与类型，不能凭它生成可操作审批。新体验复用[现有视觉规则](../../app/ui-style.md)和原生权限链路。

```text
主聊天 · 我的助手                      任务话题 · 日志延迟分析
──────────────────────                ‹ 我的助手   Mac mini · 4.5
2 执行中 · 1 待回答  ›                 正在直接回复 DSH
                                      ─────────────────────
Mac mini · 日志延迟分析                 DSH  是否对比 5.3？
已定位采集链路 · 等待回答               [仅 4.5]  [同时对比]  [补充]
[回答] [进入对话] [详情]                你   同时对比，先不要改代码

Windows · 代码评审                      [查看记录] [交付物] [停止]
执行中 · 最近同步 10:40
──────────────────────                ─────────────────────
发给我的助手…                           回复 Mac mini…       发送
```

| 入口 | 内容与动作 | 退出及异常 |
| --- | --- | --- |
| 主聊天 | 一任务一张进度卡，独立原始问题与审批，完成时给摘要、原文和文件引用。普通消息默认发给 Bot | 无活跃任务隐藏计数。退权与结果未知优先占用现有单槽状态栏，任务入口保留在菜单 |
| 任务中心 | 等待回答/审批、等待上线、执行中、中断待核实、完成归档。可按电脑过滤、搜索业务编号或选择「接续电脑会话」 | 不自动纳入所有本机会话，不重建原 DSH 会话 |
| 任务话题 | 原文、实际阶段、具备权限的工具活动和交付物。正文按页读取，标出「DSH 原文」和「Bot 摘要」 | 返回键先收起键盘和弹层，再返回来源话题。保留独立草稿、滚动锚点及任务绑定 |
| 输入框 | 引用卡片显示电脑、任务与问题摘要，发送前可取消引用。任务话题默认发给 DSH，明确 `@Bot` 的临时请求仅送 Bot | 多个候选下不对「同意」猜目标。未送达条目仅在明确仍可编辑时显示编辑和撤回 |
| 操作菜单 | 查看原会话、停止本次执行、解除关联、归档、文件 | 停止明确二次确认并绑定回合。解除关联清除后续待发权限，提示主机仍可能执行。归档不删除文件 |

高频操作采用现有气泡、底部面板与按钮，触控范围至少 44dp。窄屏长标题换行，状态有文字和 TalkBack 名称。大字体、横屏、键盘弹出和减少动画时不得盖住回答或取消按钮。上翻阅读时只更新卡片和未读标识，不强制滚到底部。

#### 模型设计

| 状态 | 关键字段 | 归属 |
| --- | --- | --- |
| `TaskView` | `taskId,taskThreadId,originThreadId,revision,lastSeq,state,connectionState,summary?,updatedAt` | 节点按任务版本投影，主聊天与详情共用 |
| `PendingHint` | `taskId,sessionId,kind,interactionKey,expiresAt?,state` | 只关联，不可凭此答复。由主机为待办生成稳定的关联键，终结后不复用 |
| `ReplyTarget` | `taskId,hostId,sessionId,pendingId?,turnId?,kind,questionDigest?,sourceRevision` | App 在交互时从有权的原始待办获取。问题 ID、选项 ID、补充原文和问题版本共同校验 |
| `ViewState` | `scope,loginGeneration,registrationEpoch,threadId,taskId,draft,anchor,afterSeq` | 手机按现有隔离维度附加空间与任务。清理旧身份缓存，不在系统通知存正文 |

#### 流程图/时序图

```mermaid
sequenceDiagram
  participant H as Bridge
  participant B as Bot Runtime
  participant A as App 任务页
  H-->>B: 关联任务有待办，附关联键
  B-->>A: 任务卡需要本人处理
  A->>H: 手机通道核对 pending/list
  H-->>A: 原始问题与有效选项
  A->>H: 本人提交原始回答或审批
  H-->>A: 已接收或已结算
  H-->>B: 待办关闭或仍需核实
  B-->>A: 更新任务中心与主聊天
```

**两条消息路径。** 普通任务原文经 [06](06-离线恢复与并发调度.md) 的节点队列发送。宿主正式提问和操作审批由 App 内嵌工作台交互组件，在本人 `/mobile/v3` 通道核实并提交，Bot 模型没有审批权。原通道不可用时可暂存问题答复，恢复后重新验证并由获权手机提交；敏感审批只能在线操作。手机未登记或无法接入工作台时解释缺项，不伪造成功。

#### 升级方案

先交付原会话跳转与只读进度，再启用内嵌原文卡。旧端无 `dsh/interactions/v1` 时仅展示「前往工作台核对」。原生推送继续区分 Bot 与工作台的签名、前缀和代次，不将一种推送重解释为另一种。应用层仅在获得同一主机对应证据后合并提醒。

#### 伪代码参考

```text
onHint(hint):
  require currentAccountAndGrant(hint)
  if hint.closed: cancelBothSurfaces(hint.key)
  else if alreadyShown(hint.key): updateExistingCard()
  else: scheduleOneReminderIfEnabled()
onTap(card):
  recheckLoginRegistrationSpaceAndBinding()
  current = loadOriginalPending(card)
  if missingOrChanged(current): refreshCardWithoutSubmitting()
  else: renderOriginalAndWaitForUser()
```

#### 接口改动

v2 仅提供任务内的待办指示与受限事件。`interactionKey` 由主机在两个已验证投影里关联，不能替代 `pendingId`。新能力缺失时待办推送只由工作台发出，Bot 不另发一次。普通进度、短暂断线和静默更新不发系统通知。需要回答、审批、上线待确认、任务完成或失败按偏好发一次零正文提醒，打开后重验权限。

#### 其他

电脑和手机可同时查看。普通输入排队，问题以宿主首次有效结算为准。收到 `submitted` 或 `continued` 入队不显示已批准。冲突、超时或其他端已处理时禁用旧按钮并刷新，不把旧答案转换成自由文本。来源不明只显示「已处理」或「状态待核实」。授权撤销即时隐藏任务正文和入口。

## 验收check_list

- [ ] 返回 Bot 后草稿仍在，任务仍执行，下一句普通聊天不会发送至 DSH。
- [ ] 主聊天没有工具日志刷屏，完整原文可从任务页或工作台查到。
- [ ] 同一提问双端只提醒一次，电脑端处理后卡片不可再答，手机通知撤销。

## 影响范围

App 路由、BotStore、工作台业务服务、推送归并、缓存、Bridge 待办投影和节点状态接口。保持 [App 分层](../../app/development.md)，业务校验在 store 和服务，依赖在 bootstrap 接线。

## 工作项拆分

预估 **40 人时**。任务列表与卡片 6，话题与返回 6，原文引用 6，待办接线 8，通知去重 6，Android 交互与回归 8。

## 主要功能场景&自测场景check_list(复杂功能必须)

- [ ] 两台电脑同时提问，引用 Windows 选项只更新对应任务；同一问题在电脑抢先结算后，手机反馈准确。
- [ ] 模拟切换账号、手机重新登记、消息乱序、离线深链接，旧卡片不能打开其他账号的任务。
- [ ] 前台长列表上翻时收到进度，锚点保持。横屏、大字号、软键盘、TalkBack 真实设备验收。
- [ ] 离线回复重新核验原问题，审批过期不能沿用。普通 `@Bot` 查询不进入宿主原会话。

## 接口文档

| 接口 | 请求 → 返回 | 范围 |
| --- | --- | --- |
| 新增 `bot/task/list`、`bot/task/get` | `list(state?,hostId?,cursor?) → items,nextCursor?`，`get(taskId) → TaskView,pendingHints,files` | App 私聊，仅本人关联任务 |
| 新增 `bot/task/events` | `taskId,afterSeq,limit? → events,nextSeq,hasMore,resetRequired` | 顺序补齐，越界先重取投影。`seq` 属于任务流 |
| 新增 Bridge `task/transcript` | `taskId,bindingRevision,beforeSourceSeq?,limit? → records,hasMore` | 只读原会话获准的用户消息、DSH 原文及可见工具事件。保留来源和序号，过滤宿主内部信息、未授权的旧回合及工具敏感参数 |
| 新增 Bridge `task/pending` | `taskId,bindingRevision → hints[],revision` | v2 不带敏感审批正文，不接受答复 |
| 复用工作台 `pending/list` | `{}` → `revision,items` | 绑定正确主机和会话后展示，按已协商的关联字段核对 |
| 复用工作台 `question/respond`、`approval/respond` | `pendingId,answers` 或 `pendingId,value → submitted,settleState,duplicate?,outcome?` | 沿用原权限、操作 ID 和冲突规则，Bot 不能代理签名 |

示例：`taskId=t1` 收到问题后 `pending/list` 已无相应待办，展示「问题已失效，请刷新」，不发送答案。用户明确回复普通消息走 `bot/task/message`，与以上待办接口分离。
