# App 文档

状态：当前维护。适用模块：[Android App / Cetus](../../apps/mobile/README.md)。

| 文档 | 用途 |
| --- | --- |
| [首页任务中心](usage.md#首页任务中心)与[工作区管理](usage.md#工作区管理) | 托管来源、原卡查证、全区预览、[第四版验收范围](../shared/feature-matrix.md#cet-031-和-cet-084) |
| [CET-031 / CET-084 第四版技术实现方案](../开发设计/CET-031-CET-084%20【App】工作台首页、任务中心与工作区管理.md) | 首页、任务抽屉和工作区管理的交互定稿、原型入口及独立验收清单 |
| [扫码连接自己的电脑](usage.md#扫码连接自己的电脑) | CET-078 开发构建的首次连接、权限与断线查证，见[现场验证范围](../shared/feature-matrix.md#cet-078-个人直连) |
| [30 秒离线演示](personal-demo.html) | 可切换工作台和独立 Bot 的交互示意，使用虚构数据，未使用实机录屏 |
| [使用说明](usage.md) | 平台登录、手机接入、实例与会话、[私聊快捷操作](usage.md#回复下的快捷操作)、文件、设置、诊断与更新 |
| [开发与构建](development.md) | Expo/Android 开发、平台与网络接线、预览、APK 构建与发布 |
| [CET-075 独立本地审核模型设计](../开发设计/CET-075%20【Bot】独立本地审核模型与增量部署.md) | [审核方式、旧偏好兼容和异常转人工](usage.md#在私聊中处理连续审批)，Android 真机待验 |
| [手机控制](device-control.md) | 本地助手的资源授权、任务续接、Android 执行与数据边界 |
| [视觉规范](ui-style.md) | 当前界面结构、主题、交互反馈与可访问性 |
| [界面回归清单](ui-regression.md) | CET-074 入口变动、账号权限、状态、对应测试及需现场补验的场景 |
| [App CHANGELOG](../../apps/mobile/CHANGELOG.md) | 源码变更与已记录的发布结果 |

跨模块接口和运行范围见[协议](../shared/protocol.md)、[权限模型](../shared/security.md)与[现状表](../shared/feature-matrix.md)。发布规则见[独立发布](../releases.md)。

设置、账号和电脑管理见[使用说明](usage.md#侧栏账号与电脑管理)。后台连接与可选独立推送的接线见[开发指南](development.md#设置账号与电脑管理)，推送条件见[现状表](../shared/feature-matrix.md#部署与环境依赖)。
