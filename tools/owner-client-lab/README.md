# owner-client-lab

真实进程验证 **DSH 内部 owner 客户端**（internal owner client）可行性的一次性实验脚本。
它回答的问题是（`docs/shared/implementation-facts.md` §D3）：

> bridge 插件进程能否在进程内起一个 loopback 官方客户端
> （`/connect` → v2 cookie → WS `/api/remote.mux` → `$events` → HTTP `$events/result`），
> 从而和桌面浏览器同级地参与 Gateway 的「广播抢答」仲裁？

答案是：**能**（2026-10-18 起，dsh 0.2.1-rc.2，真实进程实测，非 mock）。
实验记录与结论见 `.tmp/research/owner-client.md`，原始帧见 `.tmp/lab-owner-client/evidence.log`。

## 用法

```powershell
# 在仓库根目录
node tools/owner-client-lab/owner-client-lab.mjs
# 可选参数
node tools/owner-client-lab/owner-client-lab.mjs --port 3998 --no-question --no-reconnect
node tools/owner-client-lab/owner-client-lab.mjs --dsh-bin "C:\path\to\dsh\lib\bin.js"
```

行为：

1. 占用 3998（被占用则 3997/3996），启动 `dsh --profile web --port <port> --no-open`，
   从 stdout 解析带 launch token 的 URL。
2. `GET /?token=` 拿 v1 浏览器 cookie（`redirect: manual`，30 天、HttpOnly、SameSite=Strict）。
3. `GET /connect?token=...&interactions=answer` 拿 v2 owner API cookie（302 → `./api/remote.mux`）。
4. 用 v2 cookie 连 `WS /api/remote.mux`，open `$events`（`payload: {args:{}}`），记录 `ready` 帧。
5. `session/create` + `session/follow`，然后 prompt Agent 调用 shell 工具并携带
   `sandbox_permissions: "danger-full-access"` + `justification` —— 这会触发**真实**的
   `approval/request` waterfall；用 `POST /api/$events/result` 回 `{kind:'result',value:'allowed-once'}`，
   并校验 `turn/end`、`approval/asked`/`approval/decided` 审计对、工具执行。
6. 多端仲裁：第二个 owner 客户端 B（复用 v1 browserPeer cookie，相当于桌面浏览器）也连 `$events`；
   触发第二个审批，A 先答，B 必须收到 `{type:'cancel',eventId}`，B 的迟到答案 HTTP 成功但被静默忽略，
   会话审计只结算一次。
7. 提问：prompt Agent 调 `ask_user_question`，通过同一条 waterfall 回
   `{kind:'result', value:{answers:[{id, selected:[...]}]}}`。
8. 重连/重投：审批 pending 时断开 A，用旧 v2 cookie 重连必须 401；重新 `/connect` 得到新
   clientId 后仍会收到**同一个 eventId** 的重投帧并可结算（pending 身份是 eventId 而非 clientId）。
9. `taskkill /T /F` 杀掉 dsh 进程树并确认端口释放。

## 输出（全部位于实验 scope 内）

| 文件 | 内容 |
| --- | --- |
| `.tmp/lab-owner-client/evidence.log` | 关键帧原文（token/cookie 值只保留前 8 字符） |
| `.tmp/lab-owner-client/result.json` | 结构化步骤结果、审批/提问帧、清理结果 |
| `.tmp/lab-owner-client/progress.log` | 时间线 |
| `.tmp/lab-owner-client/dsh-stdout.log` / `dsh-stderr.log` | 临时 dsh 的原始输出 |

退出码 0 = 核心步骤（启动/cookie/WS/ready/审批答复/会话完成/仲裁）全部通过；
提问与重连为可选步骤，失败只记录在 `result.json`。

## 注意

- 需要本机已安装并可运行的 dsh（默认从 `%APPDATA%\npm\node_modules\@deepseek-ai\dsh` 解析）。
- 会在**同一个 `DSH_HOME`** 下创建真实 Session（属于用户数据，脚本不删除）。
- 会真实调用模型（prompt Agent），产生少量 token 消耗。
- 会真实启动/杀死一个临时 dsh 进程；端口用前会检查，退出前确认释放。
- `ws` 依赖来自仓库根 `node_modules`，脚本不安装任何依赖。
