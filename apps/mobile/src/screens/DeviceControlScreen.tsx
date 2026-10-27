import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AppState, Pressable, ScrollView, StatusBar, Text, View } from "react-native";
import type { DeviceControlRequest, DeviceControlResource, DeviceControlSnapshot, DeviceGrantAction } from "../contracts/device-control.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import { describeError } from "../store/logic.ts";
import { ChevronLeftIcon } from "../ui/codex/icons.tsx";
import { ActionButton, Badge, Card, text } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors } from "../ui/codex/tokens.ts";
import { NeuSwitch } from "../ui/neu/controls.tsx";
import { ToastHost } from "../ui/components/ToastHost.tsx";
import { ACTION_LABELS, CAPABILITY_LABELS, actionSummary, approveRequest, requestApprovalProblem, selectGrantResource, defaultGrantActions, selectionConfirmationKey, pendingRequests, taskStateLabel } from "./device-control-model.ts";

const REQUEST_STATES = { pending: "待授权", approved: "已批准", denied: "已拒绝", cancelled: "已取消", expired: "已到期", superseded: "已被新选择替代" };
const TOP_INSET = StatusBar.currentHeight ?? 24;

export function DeviceControlScreen() {
  const colors = useCodexColors();
  const api = useAppStore((state) => state.deps.deviceControl);
  const back = useAppStore((state) => state.back);
  const showToast = useAppStore((state) => state.showToast);
  const [snapshot, setSnapshot] = useState<DeviceControlSnapshot>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const busyLock = useRef(false);
  const [sourceId, setSourceId] = useState<string>();
  const [draft, setDraft] = useState<{ resource: DeviceControlResource; actions: DeviceGrantAction[] }>();
  const [selection, setSelection] = useState<DeviceControlRequest>();
  const [confirmedDifference, setConfirmedDifference] = useState<string>();
  const [appChoices, setAppChoices] = useState<DeviceControlResource[]>();
  const [appRequestId, setAppRequestId] = useState<string>();
  const readVersion = useRef(0);
  const mounted = useRef(true);

  const reload = useCallback(async () => {
    if (!api) return;
    const version = ++readVersion.current;
    try {
      const next = await api.snapshot();
      if (!mounted.current || version !== readVersion.current) return;
      setSnapshot(next);
      setError(undefined);
      setSourceId((current) => next.sources.some((row) => row.sourceId === current) ? current : next.sources[0]?.sourceId);
      setSelection((current) => {
        if (!current) return undefined;
        const actual = next.requests.find((row) => row.requestId === current.requestId);
        if (!actual || (actual.state !== "pending" && actual.state !== "superseded") || !next.tasks.some((task) => task.taskId === actual.taskId) || next.requests.some((row) => row.replacesRequestId === current.requestId)) return undefined;
        return actual;
      });
    } catch (cause) {
      if (mounted.current && version === readVersion.current) setError("状态读取失败：" + describeError(cause));
    }
  }, [api]);
  useEffect(() => {
    mounted.current = true;
    void reload();
    const unsubscribe = api?.subscribe(() => { void reload(); });
    const listener = AppState.addEventListener("change", (state) => { if (state === "active") void reload(); });
    return () => { mounted.current = false; readVersion.current += 1; unsubscribe?.(); listener.remove(); };
  }, [api, reload]);

  async function act(run: () => Promise<void>, success?: string) {
    if (busyLock.current) return;
    busyLock.current = true;
    setBusy(true);
    try {
      await run();
      if (success && mounted.current) showToast(success, "success");
    } catch (cause) { if (mounted.current) showToast(describeError(cause), "error"); }
    finally { await reload(); busyLock.current = false; if (mounted.current) setBusy(false); }
  }
  const sourceName = (id: string) => snapshot?.sources.find((row) => row.sourceId === id)?.displayName ?? "未知来源";
  const source = snapshot?.sources.find((row) => row.sourceId === sourceId);
  const controlTask = snapshot?.tasks.find((row) => row.controlsUi);
  const shownRequests = pendingRequests(snapshot?.requests ?? [], new Set(snapshot?.tasks.map((task) => task.taskId) ?? []));

  async function pick(kind: "app" | "directory" | "file", writable: boolean) {
    if (!api || !source) return;
    await act(async () => {
      if (kind === "app") {
        setAppRequestId(undefined);
        setAppChoices(await api.listApps());
        return;
      }
      const picked = await selectGrantResource(api, source.sourceId, kind, writable);
      if (!picked) { showToast("已取消选择，未新增授权", "info"); return; }
      setDraft(picked);
    });
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: TOP_INSET }}>
      <View style={{ flexDirection: "row", alignItems: "center", padding: metrics.space.lg, borderBottomWidth: 1, borderBottomColor: colors.hairline, gap: metrics.space.md }}>
        <Pressable accessibilityRole="button" accessibilityLabel="返回设置" onPress={back} hitSlop={10} style={{ padding: metrics.space.xs }}><ChevronLeftIcon size={18} color={colors.text} /></Pressable>
        <Text style={text(metrics.font.header, { color: colors.text, weight: "600", flex: 1 })}>手机能力与授权</Text>
        <ActionButton label="刷新" size="sm" disabled={busy} onPress={() => void reload()} />
      </View>
      <ScrollView contentContainerStyle={{ padding: metrics.space.lg, gap: metrics.space.lg, paddingBottom: 48 }} keyboardShouldPersistTaps="handled">
        {!api ? <Card><Body>此版本尚未接入手机权限内核，无法管理新的授权。</Body></Card> : null}
        {error ? <Card><Body>{error}。当前状态未知，请刷新后再操作。</Body></Card> : null}
        {api && !snapshot && !error ? <Body>正在读取手机能力与系统权限…</Body> : null}
        {api && snapshot ? <>
          <Section title="能力总览">
            <Body>{snapshot.settings.paused ? "全部模型访问已暂停，已保存的授权仍保留。" : "按来源与资源范围执行。配对本身不授予手机能力。"}</Body>
            <Toggle label="暂停全部模型访问" value={snapshot.settings.paused} disabled={busy} onChange={(paused) => void act(() => api.updateSettings({ paused }), paused ? "已暂停全部模型访问" : "已恢复模型访问")} />
            <Body>{controlTask ? `当前控制：${sourceName(controlTask.sourceId)} · ${controlTask.summary}` : "当前没有任务控制手机界面"}</Body>
            {snapshot.tasks.map((task) => <View key={task.taskId} style={{ gap: 6 }}>
              <Body>{sourceName(task.sourceId)} · {task.summary} · {taskStateLabel(task.state)}</Body>
              <ActionButton label={task.controlsUi ? "停止当前任务" : "停止此任务"} variant="danger" disabled={busy} onPress={() => void act(() => api.stopTask(task.taskId), "已停止任务；已发生的操作无法回滚")} />
            </View>)}
            {snapshot.capabilities.map((row) => <View key={row.id} style={{ gap: 6, paddingTop: 8 }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}><Body>{row.label}</Body><Badge label={CAPABILITY_LABELS[row.status] ?? "状态未知"} tone={row.status === "available" ? "success" : "idle"} /></View>
              {row.detail ? <Small>{row.detail}</Small> : null}
              {row.canRequestSystemPermission ? <ActionButton label={`设置${row.label}系统权限`} disabled={busy} onPress={() => void act(async () => {
                const granted = await api.ensureSystemPermission(row.id);
                showToast(granted ? "已返回系统授权流程，正在核对实际状态" : "系统权限尚未授予或已取消，请以刷新后的状态为准", granted ? "info" : "warn");
              })} /> : null}
            </View>)}
            <Small>离线、锁屏、其他任务占用是可用条件变化；不代表授权被撤销。系统设置返回后会重新读取实际状态。</Small>
          </Section>

          <Section title="执行策略">
            <Toggle label="最终提交前确认" value={snapshot.settings.confirmFinalSubmission} disabled={busy} onChange={(confirmFinalSubmission) => void act(() => api.updateSettings({ confirmFinalSubmission }), "执行策略已更新")} />
            <Body>默认关闭：范围内全自动执行，包括应用内最终提交。开启后，本机助手和电脑任务均受约束。</Body>
            <Small>{snapshot.submissionAdapters.length ? `已验证流程：${snapshot.submissionAdapters.join("、")}。其他无法验证的相关步骤交由用户接管。` : "当前没有已验证的提交适配器；开启后，无法验证的相关步骤需要人工接管，不能保证通用识别所有应用的提交行为。"}</Small>
          </Section>

          <Section title="控制来源与资源范围">
            {snapshot.sources.length === 0 ? <Body>尚无可管理来源</Body> : null}
            <View style={{ gap: 8 }}>
              {snapshot.sources.map((row) => <ActionButton key={row.sourceId} label={`${row.sourceId === sourceId ? "✓ " : ""}${row.displayName} · ${row.kind === "local" ? "本机助手" : row.online ? "电脑在线" : "电脑离线"}`} variant={row.sourceId === sourceId ? "primary" : "secondary"} disabled={busy} onPress={() => { setSourceId(row.sourceId); setDraft(undefined); setAppChoices(undefined); }} />)}
            </View>
            {source ? <>
              <Toggle label={`允许 ${source.displayName} 访问`} value={source.enabled} disabled={busy} onChange={(enabled) => void act(() => api.setSourceEnabled(source.sourceId, enabled), enabled ? "来源已启用，仍需资源授权" : "已禁用来源；离线电脑同样立即生效")} />
              <Small>来源标识：{source.sourceId}。同名电脑与重新配对的电脑不会继承授权。</Small>
              <Body>数据去向：{source.dataDestination}</Body>
              {snapshot.grants.filter((grant) => grant.sourceId === source.sourceId).map((grant) => {
                const resource = snapshot.resources.find((row) => row.resourceId === grant.resourceId);
                return <Card key={grant.grantId}>
                  <Body>{resource?.displayName ?? "已失效资源"} · {grant.lifetime === "persistent" ? "长期" : "仅当前任务"}</Body>
                  <Small>{resource?.identitySummary}{resource?.userId ? ` · 用户资料 ${resource.userId}` : ""}</Small>
                  <Body>{actionSummary(grant.actions)}{resource?.kind === "directory" && !grant.actions.includes("delete") ? " · 永久删除关闭" : ""}</Body>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                    {resource && grant.lifetime === "persistent" ? <ActionButton label="修改范围" size="sm" disabled={busy} onPress={() => setDraft({ resource, actions: [...grant.actions] })} /> : null}
                    <ActionButton label="撤销" variant="danger" size="sm" disabled={busy} onPress={() => void act(() => api.revokeGrant(grant.grantId), "已撤销资源授权")} />
                  </View>
                </Card>;
              })}
              <Small>选择真实应用或文件资源后，核对操作范围并保存。界面授权与文件工具授权分别生效；允许的文件管理器仍可能从界面修改文件。</Small>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                <ActionButton label="选择允许应用" disabled={busy || !source.enabled} onPress={() => void pick("app", false)} />
                <ActionButton label="添加只读目录" disabled={busy || !source.enabled} onPress={() => void pick("directory", false)} />
                <ActionButton label="添加可修改目录" disabled={busy || !source.enabled} onPress={() => void pick("directory", true)} />
                <ActionButton label="选择单文件" disabled={busy || !source.enabled} onPress={() => void pick("file", false)} />
              </View>
              {snapshot.resources.map((resource) => <ActionButton key={resource.resourceId} label={`配置已登记资源：${resource.displayName}`} disabled={busy || !source.enabled} onPress={() => setDraft({ resource, actions: defaultGrantActions(resource, false) })} />)}
              {draft ? <Card accent>
                <Body>核对资源：{draft.resource.displayName}</Body>
                <Small>{draft.resource.identitySummary}{draft.resource.userId ? ` · 用户资料 ${draft.resource.userId}` : ""}</Small>
                <Small>操作范围仅适用于 {source.displayName}。永久删除需单独开启，系统未授予的操作不可选。</Small>
                {draft.resource.systemActions.map((action) => <Toggle key={action} label={ACTION_LABELS[action]} value={draft.actions.includes(action)} disabled={busy} onChange={(checked) => setDraft((current) => {
                  if (!current) return current;
                  let actions = checked ? [...new Set([...current.actions, action])] : current.actions.filter((item) => item !== action);
                  if (action === "act" && checked) actions = [...new Set([...actions, "observe" as const])];
                  if (action === "observe" && !checked) actions = actions.filter((item) => item !== "act");
                  return { ...current, actions };
                })} />)}
                <ActionButton label="保存此来源的长期授权" variant="primary" disabled={busy || draft.actions.length === 0 || !source.enabled || !!error} onPress={() => void act(async () => { await api.saveGrant({ sourceId: source.sourceId, resourceId: draft.resource.resourceId, actions: draft.actions }); setDraft(undefined); }, "已保存此来源的资源授权")} />
                <ActionButton label="取消" disabled={busy} onPress={() => setDraft(undefined)} />
              </Card> : null}
            </> : null}
          </Section>

          {appChoices ? <Section title="选择允许应用">
            <Small>以下来自系统可启动应用列表。包名与用户资料共同标识资源，选择后仍需核对范围。</Small>
            {appChoices.length === 0 ? <Body>没有可选择的应用；请检查当前用户资料与系统支持状态。</Body> : appChoices.map((resource) => <View key={resource.resourceId} style={{ gap: 4 }}>
              <ActionButton label={resource.displayName} disabled={busy} onPress={() => void act(async () => {
                if (appRequestId) {
                  const chosen = await api.selectRequestResource(appRequestId, resource.resourceId);
                  setConfirmedDifference(undefined);
                  if (!chosen) { showToast("已取消选择，未批准请求", "info"); return; }
                  setSelection(chosen);
                } else setDraft({ resource, actions: defaultGrantActions(resource, false) });
                setAppChoices(undefined);
              })} />
              <Small>{resource.identitySummary} · 用户资料 {resource.userId ?? "未知"}</Small>
            </View>)}
            <ActionButton label="取消选择应用" disabled={busy} onPress={() => { setAppChoices(undefined); setAppRequestId(undefined); }} />
          </Section> : null}

          <Section title={`手机待授权 · ${shownRequests.length}`}>
            <Small>这些请求由手机决定，不是电脑端审批。后台请求保留在此列表，不会强行打开系统弹窗。</Small>
            {shownRequests.length === 0 ? <Body>没有待处理请求</Body> : null}
            {shownRequests.map((requestRow) => {
              const request = selection?.requestId === requestRow.requestId ? selection : requestRow;
              const problem = requestApprovalProblem(request);
              return <Card key={request.requestId} accent>
                <Body>{sourceName(request.sourceId)} · {request.taskSummary}</Body>
                <Small>任务：{request.taskId} · 到期：{new Date(request.deadlineAt).toLocaleString()}</Small>
                <Body>申请目标：{request.targetSummary}</Body>
                <Body>操作：{actionSummary(request.actions)} · 仅此任务有效</Body>
                <Body>数据去向：{request.dataDestination}</Body>
                {request.resolvedResource ? <Body>实际资源：{request.resolvedResource.displayName} · {request.resolvedResource.identitySummary ?? request.resolvedResource.resourceId}</Body> : <Small>尚未选择真实资源；名称与位置提示不授予访问权。</Small>}
                {request.selectionChanged ? <>
                  <Body>选择存在差异：原申请「{request.originalTargetSummary ?? request.targetSummary}」，实际选择「{request.resolvedResource?.displayName}」。原申请已被替代，不会执行原目标。</Body>
                  <Toggle label="我确认按上述实际资源继续" value={selection?.requestId === request.requestId && confirmedDifference === selectionConfirmationKey(request)} disabled={busy} onChange={(value) => { setSelection(request); setConfirmedDifference(value ? selectionConfirmationKey(request) : undefined); }} />
                </> : null}
                {problem ? <Small>{problem}</Small> : null}
                <View style={{ gap: 8 }}>
                  <ActionButton label={request.resolvedResource ? "重新选择真实资源" : "选择真实资源"} disabled={busy || !!error || request.state === "superseded"} onPress={() => void act(async () => {
                    if (request.selectionKind === "app" || request.resolvedResource?.kind === "app") {
                      setAppRequestId(request.requestId);
                      setAppChoices(await api.listApps());
                      return;
                    }
                    const chosen = await api.selectRequestResource(request.requestId);
                    setConfirmedDifference(undefined);
                    if (!chosen) { showToast("已取消选择，未批准请求", "info"); return; }
                    setSelection(chosen);
                  })} />
                  <ActionButton label={request.selectionChanged ? "批准实际资源，仅此任务" : "批准，仅此任务"} variant="primary" disabled={busy || !!error || !!problem || snapshot.settings.paused || (request.selectionChanged === true && !(selection?.requestId === request.requestId && confirmedDifference === selectionConfirmationKey(request)))} onPress={() => void act(async () => { await approveRequest(api, request, confirmedDifference === selectionConfirmationKey(request)); setSelection(undefined); setConfirmedDifference(undefined); }, "已批准当前任务；将重新核验资源后继续")} />
                  <ActionButton label="拒绝" variant="danger" disabled={busy} onPress={() => void act(async () => {
                    const result = await api.decideRequest({ requestId: request.requestId, selectionRevision: request.selectionRevision, decision: "denied", acceptSelectionChange: false });
                    if (result.state !== "denied") throw new Error("请求未被拒绝，请查看实际状态");
                    setSelection(undefined);
                  }, "已拒绝；同任务重试不会重复弹出")} />
                </View>
              </Card>;
            })}
            {snapshot.requests.filter((row) => row.state !== "pending").slice(-8).reverse().map((row) => <Small key={row.requestId}>{sourceName(row.sourceId)} · {row.targetSummary} · {REQUEST_STATES[row.state]}</Small>)}
          </Section>

          <Section title="数据与访问记录">
            <Body>屏幕文字、节点、截图和选定文件内容可能发送到本机所选模型服务，或指定电脑及其模型服务。只在授权范围内采集。</Body>
            <Small>任务结束清理手机可控的临时授权和缓存。已回传的电脑附件、模型服务和历史数据遵循各自的保留规则，停止或撤销不能追回已发送内容。</Small>
            <Small>访问记录仅含来源、资源摘要、操作、时间、决定和结果；不记录原图、文件全文、输入全文或密钥。</Small>
            {snapshot.audit.length === 0 ? <Body>暂无访问记录</Body> : snapshot.audit.slice(-30).reverse().map((row) => <View key={row.auditId} style={{ borderTopWidth: 1, borderTopColor: colors.hairline, paddingTop: 8 }}>
              <Small>{new Date(row.at).toLocaleString()} · {sourceName(row.sourceId)}</Small>
              <Body>{row.resourceSummary} · {actionSummary(row.actions)}</Body>
              <Small>{row.decision} · {row.result}</Small>
            </View>)}
          </Section>
          {snapshot.migrationPending || (snapshot.migrationDirectories?.length ?? 0) > 0 ? <Section title="旧授权待迁移">
            <Body>旧目录的系统访问权可以保留，但旧全局授权不会自动授予任何电脑。请在上方选择具体来源，重新选择资源并核对范围。旧写票据不会转换为新授权。</Body>
            {snapshot.migrationDirectories?.map((directory, index) => <View key={`${index}:${directory.displayName}`} style={{ gap: 4, borderTopWidth: 1, borderTopColor: colors.hairline, paddingTop: 8 }}>
              <Body>{directory.displayName}</Body>
              <Small>原范围：{directory.mode === "rw" ? "读写" : "只读"} · {directory.available ? "系统访问可用" : "系统访问不可用"}</Small>
              <Small>仅展示旧目录。请为选定来源重新选择此目录并核对授权，永久删除默认关闭。</Small>
            </View>)}
          </Section> : null}
        </> : null}
      </ScrollView>
      <ToastHost />
    </View>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const colors = useCodexColors();
  return <View style={{ gap: metrics.space.sm }}><Text accessibilityRole="header" style={text(metrics.font.small, { color: colors.textTertiary, weight: "600" })}>{title}</Text><Card style={{ gap: metrics.space.md }}>{children}</Card></View>;
}
function Body({ children }: { children: ReactNode }) {
  const colors = useCodexColors();
  return <Text style={text(metrics.font.small, { color: colors.text, lineHeight: 21 })}>{children}</Text>;
}
function Small({ children }: { children: ReactNode }) {
  const colors = useCodexColors();
  return <Text style={text(metrics.font.tiny, { color: colors.textTertiary, lineHeight: 19 })}>{children}</Text>;
}
function Toggle({ label, value, disabled, onChange }: { label: string; value: boolean; disabled: boolean; onChange: (value: boolean) => void }) {
  return <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}><View style={{ flex: 1 }}><Body>{label}</Body></View><NeuSwitch value={value} disabled={disabled} onValueChange={onChange} accessibilityLabel={label} /></View>;
}
