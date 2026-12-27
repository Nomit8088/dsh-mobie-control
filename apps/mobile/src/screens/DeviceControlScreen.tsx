import { Children, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Alert, AppState, BackHandler, Pressable, ScrollView, Text, View } from "react-native";
import type { DeviceControlRequest, DeviceControlResource, DeviceControlSnapshot, DeviceGrantAction } from "../contracts/device-control.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import { describeError } from "../store/logic.ts";
import { ChevronRightIcon } from "../ui/codex/icons.tsx";
import { ActionButton, text } from "../ui/codex/Primitives.tsx";
import { useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { ToastHost } from "../ui/components/ToastHost.tsx";
import { useLayoutFrame } from "../ui/hooks/useLayoutFrame.ts";
import { screenEdges, useScreenInsets } from "../ui/hooks/useScreenInsets.ts";
import { ControlBody, ControlList, ControlNote, ControlRow, ControlSearch, ControlSection, ControlToggle, GrantSummary } from "./device-control-components.tsx";
import { ACTION_LABELS, CAPABILITY_LABELS, CATEGORY_CAPABILITIES, CATEGORY_LABELS, actionSummary, activeRequest, approveRequest, categoryAuthorizationCount, categoryResources, changeGrantAction, grantAccessNotice, grantDraft, pendingRequests, requestApprovalProblem, resourceAuthorization, selectionConfirmationKey, systemPermissionView, taskStateLabel, type ResourceCategory } from "./device-control-model.ts";
import { TopBar, TopBarBackButton, TopBarTitle } from "../ui/codex/TopBar.tsx";

const REQUEST_STATES = { pending: "待授权", approved: "已批准", denied: "已拒绝", cancelled: "已取消", expired: "已到期", superseded: "已被新选择替代" };
type PageData =
  | { kind: "overview" | "sources" | "requests" | "policy" | "audit" | "migration" | "tasks" }
  | { kind: "source"; sourceId: string }
  | { kind: "capability"; capabilityId: string; sourceId?: string }
  | { kind: "resources"; sourceId: string; category: ResourceCategory; query: string; offset: number }
  | { kind: "resource"; sourceId: string; resource: DeviceControlResource; actions: DeviceGrantAction[] }
  | { kind: "request"; requestId: string; sourceId: string; confirmedDifference?: string }
  | { kind: "requestApps"; requestId: string; sourceId: string; taskId: string; query: string; offset: number };
type Page = PageData & { key: string };

export function DeviceControlScreen() {
  const colors = useCodexColors();
  const insets = useScreenInsets();
  const api = useAppStore((state) => state.deps.deviceControl);
  const storeBack = useAppStore((state) => state.back);
  const showToast = useAppStore((state) => state.showToast);
  const [snapshot, setSnapshot] = useState<DeviceControlSnapshot>();
  const snapshotRef = useRef<DeviceControlSnapshot | undefined>(undefined);
  const [error, setError] = useState<string>();
  const [operations, setOperations] = useState<ReadonlySet<string>>(new Set());
  const locks = useRef(new Set<string>());
  const [pages, setPages] = useState<Page[]>([{ kind: "overview", key: "overview" }]);
  const pagesRef = useRef(pages);
  const nextPage = useRef(0);
  const [apps, setApps] = useState<DeviceControlResource[]>();
  const [appsError, setAppsError] = useState<string>();
  const [now, setNow] = useState(Date.now);
  const readVersion = useRef(0);
  const mounted = useRef(true);
  const page = pages[pages.length - 1]!;
  const isCurrentPage = (key: string) => mounted.current && pagesRef.current.at(-1)?.key === key;
  function changePages(change: (current: Page[]) => Page[]) {
    const next = change(pagesRef.current); pagesRef.current = next; setPages(next);
  }
  function push(data: PageData) { changePages((current) => [...current, { ...data, key: "control-page:" + ++nextPage.current }]); }
  function updatePage(key: string, change: (current: Page) => Page) { changePages((current) => current.map((row) => row.key === key ? change(row) : row)); }
  const back = useCallback(() => {
    if (pagesRef.current.length <= 1) { storeBack(); return; }
    const next = pagesRef.current.slice(0, -1); pagesRef.current = next; setPages(next);
  }, [storeBack]);
  const reload = useCallback(async (): Promise<DeviceControlSnapshot | undefined> => {
    if (!api) return undefined;
    const version = ++readVersion.current;
    try {
      const next = await api.snapshot();
      if (!mounted.current || version !== readVersion.current) return undefined;
      snapshotRef.current = next; setSnapshot(next); setNow(Date.now()); setError(undefined); return next;
    } catch (cause) {
      if (mounted.current && version === readVersion.current) setError("状态读取失败：" + describeError(cause));
      return undefined;
    }
  }, [api]);
  useEffect(() => {
    mounted.current = true; void reload();
    const unsubscribe = api?.subscribe(() => { void reload(); });
    const state = AppState.addEventListener("change", (value) => { if (value === "active") void reload(); });
    const hardwareBack = BackHandler.addEventListener("hardwareBackPress", () => { back(); return true; });
    return () => { mounted.current = false; readVersion.current += 1; unsubscribe?.(); state.remove(); hardwareBack.remove(); };
  }, [api, reload, back]);
  useEffect(() => {
    const deadlines = snapshot?.requests.map((request) => Date.parse(request.deadlineAt)).filter((deadline) => deadline > Date.now()) ?? [];
    if (!deadlines.length) return;
    const timer = setTimeout(() => { setNow(Date.now()); void reload(); }, Math.min(2_147_483_647, Math.max(1, Math.min(...deadlines) - Date.now() + 5)));
    return () => clearTimeout(timer);
  }, [snapshot, reload]);
  async function run(key: string, action: () => Promise<void>) {
    if (locks.current.has(key)) return;
    locks.current.add(key); setOperations(new Set(locks.current));
    try { await action(); }
    catch (cause) { if (mounted.current) showToast(describeError(cause), "error"); }
    finally { await reload(); locks.current.delete(key); if (mounted.current) setOperations(new Set(locks.current)); }
  }
  const busy = (key: string) => operations.has(key);
  const pending = snapshot ? pendingRequests(snapshot.requests, new Set(snapshot.tasks.map((task) => task.taskId))).filter((request) => Date.parse(request.deadlineAt) > now) : [];
  const sourceName = (id: string) => snapshot?.sources.find((row) => row.sourceId === id)?.displayName ?? "已失效来源";
  const loadApps = async () => {
    if (!api) return;
    await run("apps:load", async () => {
      setAppsError(undefined);
      try { const result = await api.listApps(); if (mounted.current) setApps(result); }
      catch (cause) { if (mounted.current) setAppsError("应用列表读取失败：" + describeError(cause)); }
    });
  };
  useEffect(() => {
    if ((page.kind === "requestApps" || page.kind === "resources" && page.category === "apps") && apps === undefined && !appsError) void loadApps();
  }, [page.key, apps, appsError]);

  function openResource(resource: DeviceControlResource, sourceId: string) {
    const current = snapshotRef.current;
    if (!current?.sources.some((source) => source.sourceId === sourceId)) return;
    push({ kind: "resource", sourceId, resource, actions: grantDraft(current, sourceId, resource) });
  }
  function openRequest(request: DeviceControlRequest) { push({ kind: "request", requestId: request.requestId, sourceId: request.sourceId }); }
  async function pickFile(kind: "file" | "directory", origin: Page & { sourceId: string }) {
    if (!api) return;
    const sourceId = origin.sourceId;
    await run("picker", async () => {
      const picked = await api.pickResource({ kind, sourceId, writable: true });
      if (!isCurrentPage(origin.key)) return;
      if (!picked) { showToast("已取消选择，未新增授权", "info"); return; }
      const fresh = await reload();
      if (!isCurrentPage(origin.key) || !fresh?.sources.some((source) => source.sourceId === sourceId && source.enabled)) return;
      openResource(picked, sourceId);
    });
  }
  async function selectRequest(request: DeviceControlRequest, origin: Page, selectedApp?: DeviceControlResource) {
    if (!api || !snapshotRef.current || !activeRequest(snapshotRef.current, request.requestId)) return;
    await run("request:" + request.requestId, async () => {
      const chosen = await api.selectRequestResource(request.requestId, selectedApp?.resourceId);
      if (!isCurrentPage(origin.key)) return;
      if (!chosen) { showToast("已取消选择，未批准请求", "info"); return; }
      const fresh = await reload();
      if (!isCurrentPage(origin.key) || !fresh || chosen.sourceId !== request.sourceId || chosen.taskId !== request.taskId || !activeRequest(fresh, chosen.requestId)) return;
      if (origin.kind === "requestApps") {
        changePages((current) => current.slice(0, -1).map((row, index, previous) => index === previous.length - 1 && row.kind === "request" && row.sourceId === request.sourceId ? { ...row, requestId: chosen.requestId, confirmedDifference: undefined } : row));
      } else updatePage(origin.key, (current) => current.kind === "request" ? { ...current, requestId: chosen.requestId, confirmedDifference: undefined } : current);
    });
  }
  async function permissionAction(capabilityId: string) {
    if (!api) return;
    const cap = snapshotRef.current?.capabilities.find((row) => row.id === capabilityId); if (!cap) return;
    const view = systemPermissionView(cap, !!api.openSystemPermissionSettings);
    await run("permission:" + capabilityId, async () => {
      if (view.action === "settings") await api.openSystemPermissionSettings?.(capabilityId);
      else if (view.action === "request") {
        await api.ensureSystemPermission(capabilityId);
        const fresh = await reload();
        if (fresh && mounted.current) showToast("已核对系统权限，请查看当前状态", "info");
      }
    });
  }
  function permissionSection(capabilityId: string, sourceId?: string): ReactNode {
    const cap = snapshot?.capabilities.find((row) => row.id === capabilityId); if (!cap || !api) return null;
    const view = systemPermissionView(cap, !!api.openSystemPermissionSettings);
    return <ControlSection title="系统权限">
      <ControlRow title={cap.label} value={view.label} />
      {cap.detail ? <ControlNote>{cap.detail}</ControlNote> : null}
      {view.action !== "none" ? <View style={{ padding: 16, paddingTop: 0 }}><ActionButton label={busy("permission:" + capabilityId) ? "正在处理系统权限…" : view.actionLabel} disabled={busy("permission:" + capabilityId)} onPress={() => void permissionAction(capabilityId)} /></View> : null}
      <ControlNote>系统权限不会自动授予{sourceId ? "此来源" : "来源"}访问权。</ControlNote>
    </ControlSection>;
  }

  let title = "手机能力与授权";
  let content: ReactNode;
  let footer: ReactNode;
  if (!api) content = <ControlNote>此版本尚未接入手机权限管理。</ControlNote>;
  else if (!snapshot) content = <ControlNote>{error ?? "正在读取手机能力与系统权限…"}</ControlNote>;
  else if (page.kind === "overview") {
    content = <PageScroll>
      {pending.length ? <PendingRequestsCard requests={pending} sourceName={sourceName} onOpen={openRequest} onAll={() => push({ kind: "requests" })} /> : null}
      <ControlSection title="能力总览">{snapshot.capabilities.map((cap) => <ControlRow key={cap.id} title={cap.label} value={CAPABILITY_LABELS[cap.status]} onPress={() => push({ kind: "capability", capabilityId: cap.id })} />)}</ControlSection>
      <ControlSection title="访问管理">
        <ControlRow title="控制来源" subtitle="按本机助手或配对电脑分别授权" value={snapshot.sources.length + " 个"} onPress={() => push({ kind: "sources" })} />
        <ControlRow title="当前任务" subtitle={snapshot.tasks.find((task) => task.controlsUi)?.summary ?? "当前没有任务控制手机界面"} value={snapshot.tasks.length + " 项"} onPress={() => push({ kind: "tasks" })} />
        <ControlToggle label="暂停全部模型访问" detail="立即停止所有活动任务，保留长期授权" value={snapshot.settings.paused} disabled={busy("settings:paused")} onChange={(paused) => void run("settings:paused", () => api.updateSettings({ paused }))} />
      </ControlSection>
      <ControlSection>
        <ControlRow title="执行策略" value={snapshot.settings.confirmFinalSubmission ? "提交前确认" : "授权范围内自动执行"} onPress={() => push({ kind: "policy" })} />
        <ControlRow title="数据与访问记录" value={snapshot.audit.length + " 条"} onPress={() => push({ kind: "audit" })} />
        {snapshot.migrationPending || snapshot.migrationDirectories?.length ? <ControlRow title="旧目录待迁移" value={(snapshot.migrationDirectories?.length ?? 0) + " 项"} onPress={() => push({ kind: "migration" })} /> : null}
      </ControlSection>

    </PageScroll>;
  } else if (page.kind === "sources") {
    title = "控制来源";
    content = <ControlList key={page.key} data={snapshot.sources} itemKey={(source) => source.sourceId} empty="尚无可管理来源"
      renderItem={(source) => <ControlRow title={source.displayName} subtitle={source.kind === "local" ? "本机助手" : source.online ? "电脑在线" : "电脑离线，仍可管理授权"} value={source.enabled ? "已启用" : "已停用"} onPress={() => push({ kind: "source", sourceId: source.sourceId })} />} />;
  } else if (page.kind === "source") {
    const source = snapshot.sources.find((row) => row.sourceId === page.sourceId); title = source?.displayName ?? "来源已失效";
    content = source ? <PageScroll>
      <ControlSection><ControlToggle label="允许此来源访问" detail="关闭会停止此来源的任务。开启后仍需逐项授权。" value={source.enabled} disabled={busy("source:" + source.sourceId)} onChange={(enabled) => void run("source:" + source.sourceId, () => api.setSourceEnabled(source.sourceId, enabled))} /></ControlSection>
      <ControlSection title="资源权限">{(Object.keys(CATEGORY_LABELS) as ResourceCategory[]).map((category) => <ControlRow key={category} title={CATEGORY_LABELS[category]} value={categoryAuthorizationCount(snapshot, source.sourceId, category) + " 项长期授权"} onPress={() => push({ kind: "resources", sourceId: source.sourceId, category, query: "", offset: 0 })} />)}</ControlSection>
      <ControlSection title="数据去向"><ControlNote>{source.dataDestination}</ControlNote></ControlSection>
      <ControlBody muted>授权仅限此来源；离线仍保留。</ControlBody>
    </PageScroll> : <ControlNote>此来源已移除，请返回选择其他来源。</ControlNote>;
  } else if (page.kind === "resources" || page.kind === "requestApps") {
    const source = snapshot.sources.find((row) => row.sourceId === page.sourceId);
    const category = page.kind === "requestApps" ? "apps" : page.category;
    title = page.kind === "requestApps" ? "为请求选择应用" : CATEGORY_LABELS[category];
    const resources = categoryResources(snapshot, category, apps, page.query);
    const request = page.kind === "requestApps" ? activeRequest(snapshot, page.requestId, now) : undefined;
    const loading = category === "apps" && busy("apps:load");
    content = !source ? <ControlNote>来源已移除，请返回。</ControlNote> : page.kind === "requestApps" && (!request || request.sourceId !== page.sourceId || request.taskId !== page.taskId) ? <ControlNote>请求已结束或到期，不能再选择资源。</ControlNote> : <ControlList key={page.key} data={resources} itemKey={(resource) => resource.resourceId} resetKey={page.query} offset={page.offset} onScroll={(offset) => updatePage(page.key, (current) => current.kind === "resources" || current.kind === "requestApps" ? { ...current, offset } : current)}
      header={<>
        <ControlNote>{source.displayName}{page.kind === "requestApps" ? " · 仅当前任务" : ""}</ControlNote>
        <ControlSearch query={page.query} label={category === "apps" ? "搜索应用名称或包名" : "搜索资源名称"} onChange={(query) => updatePage(page.key, (current) => current.kind === "resources" || current.kind === "requestApps" ? { ...current, query, offset: 0 } : current)} />
        {category === "apps" ? <View style={{ paddingHorizontal: 16, paddingBottom: 12, gap: 8 }}>{appsError ? <ControlBody muted>{appsError}</ControlBody> : null}<ActionButton label={loading ? "正在读取应用…" : "刷新应用列表"} disabled={loading} onPress={() => void loadApps()} /></View> : null}
        {category === "files" && page.kind === "resources" ? <View style={{ paddingHorizontal: 16, paddingBottom: 12, gap: 8 }}>
          <ActionButton label={busy("picker") ? "正在选择资源…" : "选择目录"} disabled={!source.enabled || busy("picker")} onPress={() => void pickFile("directory", page)} />
          <ActionButton label="选择单个文件" disabled={!source.enabled || busy("picker")} onPress={() => void pickFile("file", page)} />
          <ControlBody muted>选择后仍需保存授权。</ControlBody>
        </View> : null}
      </>}
      empty={loading ? "正在读取应用列表…" : page.query ? "没有匹配的资源" : "没有可配置的资源"}
      renderItem={(resource) => <ControlRow title={resource.displayName} subtitle={resourceAuthorization(snapshot, source.sourceId, resource)} value={resource.kind === "directory" ? "目录" : undefined}
        disabled={page.kind === "requestApps" && busy("request:" + page.requestId)} onPress={() => {
          if (page.kind === "requestApps" && request) void selectRequest(request, page, resource);
          else openResource(resource, source.sourceId);
        }} />} />;
  } else if (page.kind === "resource") {
    const source = snapshot.sources.find((row) => row.sourceId === page.sourceId);
    const resource = snapshot.resources.find((row) => row.resourceId === page.resource.resourceId) ?? page.resource;
    const mutation = "grant:" + page.sourceId + ":" + resource.resourceId;
    const matchesResource = (grant: DeviceControlSnapshot["grants"][number]) => grant.sourceId === page.sourceId && grant.resourceId === resource.resourceId;
    const grants = snapshot.grants.filter(matchesResource);
    const persistent = grants.filter(grant => grant.lifetime === "persistent");
    const saved = new Set(persistent.flatMap(grant => grant.actions));
    const temporary = new Set(grants.filter(grant => grant.lifetime === "task").flatMap(grant => grant.actions));
    const modified = saved.size !== page.actions.length || page.actions.some(action => !saved.has(action));
    const cleared = !!persistent.length && !page.actions.length;
    const category = resource.kind === "app" ? "apps" : resource.kind === "directory" || resource.kind === "file" ? "files" : resource.kind;
    title = resource.displayName;
    const writable = !!source?.enabled && !busy(mutation) && !error;
    const access = source && grantAccessNotice(snapshot, source, category);
    const summary = [source?.displayName, saved.size ? actionSummary([...saved]) : "未授予长期权限", access].filter(Boolean).join(" · ");
    const grantTitle = saved.size ? access ? "已保存长期授权" : "当前已授权" : temporary.size ? "仅有任务授权" : "当前未授权";
    const revoke = () => {
      if (!source || !persistent.length || busy(mutation) || error) return;
      Alert.alert("撤销此资源的全部授权？", `将撤销「${source.displayName}」对「${resource.displayName}」的长期和临时授权，并停止此来源的所有活动任务。已发送的数据无法收回。`, [
        { text: "取消", style: "cancel" },
        { text: "确认撤销", style: "destructive", onPress: () => {
          if (!isCurrentPage(page.key)) return;
          void run(mutation, async () => {
            const fresh = await reload();
            if (!fresh || !isCurrentPage(page.key)) return;
            // The service revokes both lifetimes for the source/resource pair.
            const latest = fresh.grants.filter(matchesResource);
            if (latest.length !== grants.length || latest.some(grant => !grants.some(row => row.grantId === grant.grantId
              && row.lifetime === grant.lifetime && row.actions.length === grant.actions.length
              && row.actions.every(action => grant.actions.includes(action))))) {
              throw new Error("授权已变化，请核对后再撤销");
            }
            await api.revokeGrant(persistent[0]!.grantId);
            const result = await reload();
            if (!result || !isCurrentPage(page.key)) return;
            if (result.grants.some(matchesResource)) throw new Error("仍有授权，请核对后重试");
            showToast(`已撤销「${source.displayName}」对「${resource.displayName}」的授权`, "success");
            back();
          });
        } },
      ]);
    };
    content = !source ? <ControlNote>此来源已移除，当前编辑已失效。</ControlNote> : <PageScroll>
      <GrantSummary title={error ? "授权待核实 · 上次记录" : grantTitle}
        detail={[summary, temporary.size ? "任务授权 · " + actionSummary([...temporary]) : undefined, resource.displayName,
          resource.identitySummary, resource.userId && "用户资料 " + resource.userId].filter(Boolean).join("\n")} />
      <ControlSection title="此来源的长期权限">
        {resource.systemActions.map((action) => <ControlToggle key={action} draft label={ACTION_LABELS[action]} value={page.actions.includes(action)} disabled={!writable} detail={action === "delete" ? "独立授权，默认关闭" : action === "act" ? "操作界面同时需要查看权限" : undefined} onChange={(checked) => updatePage(page.key, (current) => current.kind === "resource" ? { ...current, actions: changeGrantAction(current.actions, action, checked) } : current)} />)}
        {!resource.systemActions.length ? <ControlNote>当前系统未提供可授予的操作权限。</ControlNote> : null}
        {snapshot.tasks.some(task => task.sourceId === source.sourceId) ? <ControlNote>保存或撤销会停止此来源的所有活动任务。</ControlNote> : null}
      </ControlSection>
      {!source.enabled ? <ControlBody muted>此来源已停用。返回来源页面启用后才能保存新授权。</ControlBody> : null}
      {permissionSection(CATEGORY_CAPABILITIES[category], source.sourceId)}
      <ControlSection title="数据去向"><ControlNote>{source.dataDestination}</ControlNote></ControlSection>
      <ControlBody muted>{resource.kind === "app" ? "应用界面与文件工具分别授权。允许文件管理器操作界面时，它仍可能修改文件。" : resource.kind === "file" || resource.kind === "directory" ? "仅限文件工具，保存后生效。" : "仅此来源可读取，其他来源不继承。"}</ControlBody>
    </PageScroll>;
    footer = source ? <Footer>
      <View accessibilityLiveRegion="polite"><ControlBody muted>{error ? "授权状态待核实，请刷新。" : cleared ? "已选 0 项。确认撤销前，原授权保持不变。"
        : modified ? `尚未保存 · 已选 ${page.actions.length} 项。返回将放弃修改。` : "选择后点按保存，长期授权才会变更。"}</ControlBody></View>
      {!cleared ? <ActionButton label={busy(mutation) ? "正在处理…" : "保存授权"} variant="primary" disabled={!writable || !modified || !page.actions.length || page.actions.some((action) => !resource.systemActions.includes(action))} onPress={() => void run(mutation, async () => {
        if (!snapshotRef.current?.sources.some((row) => row.sourceId === page.sourceId && row.enabled)) throw new Error("此来源已停用或移除");
        await api.saveGrant({ sourceId: page.sourceId, resourceId: resource.resourceId, actions: [...page.actions] });
        if (mounted.current) showToast("已保存 " + source.displayName + " 的资源授权", "success");
        if (isCurrentPage(page.key)) back();
      })} /> : null}
      {persistent.length ? <ActionButton label={cleared ? busy(mutation) ? "正在撤销…" : "撤销全部授权" : "撤销授权"} variant="danger" disabled={busy(mutation) || !!error} onPress={revoke} /> : null}
    </Footer> : null;
  } else if (page.kind === "capability") {
    const capability = snapshot.capabilities.find((row) => row.id === page.capabilityId); title = capability?.label ?? "手机能力";
    const category = (Object.keys(CATEGORY_CAPABILITIES) as ResourceCategory[]).find((key) => CATEGORY_CAPABILITIES[key] === page.capabilityId);
    content = <PageScroll>{permissionSection(page.capabilityId, page.sourceId)}
      <ControlSection title="来源授权">

        {snapshot.sources.map((source) => <ControlRow key={source.sourceId} title={source.displayName} value={categoryAuthorizationCount(snapshot, source.sourceId, category ?? "files") + " 项长期授权"} onPress={() => category ? push({ kind: "resources", sourceId: source.sourceId, category, query: "", offset: 0 }) : push({ kind: "source", sourceId: source.sourceId })} />)}
      </ControlSection>
    </PageScroll>;
  } else if (page.kind === "requests") {
    title = "待授权请求";
    content = <ControlList key={page.key} data={pending} itemKey={(request) => request.requestId} empty="没有待处理请求" header={<ControlNote>批准仅对当前任务有效。</ControlNote>}
      renderItem={(request) => <ControlRow title={request.targetSummary} subtitle={sourceName(request.sourceId) + " · " + request.taskSummary} value={request.selectionChanged ? "需核对差异" : "待授权"} onPress={() => openRequest(request)} />} />;
  } else if (page.kind === "request") {
    const request = snapshot.requests.find((row) => row.requestId === page.requestId && row.sourceId === page.sourceId);
    const active = activeRequest(snapshot, page.requestId, now);
    const problem = request ? !active ? "请求已结束或到期，不能继续授权" : requestApprovalProblem(request, now) : "请求已不存在";
    title = "核对任务授权";
    const mutation = "request:" + page.requestId;
    const source = snapshot.sources.find((row) => row.sourceId === page.sourceId);
    content = request ? <PageScroll>
      <ControlSection title="来源与目标"><ControlRow title={sourceName(request.sourceId)} subtitle={request.taskSummary} value={REQUEST_STATES[request.state]} />
        <ControlNote>申请目标：{request.targetSummary}{"\n"}操作：{actionSummary(request.actions)}{"\n"}到期：{new Date(request.deadlineAt).toLocaleString()}</ControlNote>
      </ControlSection>
      <ControlSection title="实际资源">
        <ControlNote>{request.resolvedResource ? request.resolvedResource.displayName + (request.resolvedResource.identitySummary ? "\n" + request.resolvedResource.identitySummary : "") : "尚未选择真实资源。"}</ControlNote>
        {request.selectionChanged ? <>
          <ControlNote>选择存在差异：原申请「{request.originalTargetSummary ?? request.targetSummary}」，实际选择「{request.resolvedResource?.displayName}」。请明确核对后再批准。</ControlNote>
          <ControlToggle label="我确认按上述实际资源继续" value={page.confirmedDifference === selectionConfirmationKey(request)} disabled={!active || busy(mutation)} onChange={(value) => updatePage(page.key, (current) => current.kind === "request" ? { ...current, confirmedDifference: value ? selectionConfirmationKey(request) : undefined } : current)} />
        </> : null}
        {problem ? <ControlNote>{problem}</ControlNote> : null}
        <View style={{ padding: 16, paddingTop: 0 }}><ActionButton label={request.resolvedResource ? "重新选择真实资源" : "选择真实资源"} disabled={!active || request.state === "superseded" || busy(mutation) || !!error} onPress={() => {
          if (request.selectionKind === "app" || request.resolvedResource?.kind === "app") push({ kind: "requestApps", requestId: request.requestId, sourceId: request.sourceId, taskId: request.taskId, query: "", offset: 0 });
          else void selectRequest(request, page);
        }} /></View>
      </ControlSection>
      <ControlSection title="数据去向"><ControlNote>{request.dataDestination}</ControlNote></ControlSection>
      <ControlBody muted>仅当前任务有效。批准后由原任务重新核验资源再继续；任务结束即清理临时授权。</ControlBody>
    </PageScroll> : <ControlNote>请求已不存在，请返回待授权列表。</ControlNote>;
    footer = request ? <Footer>
      <ActionButton label={busy(mutation) ? "正在处理请求…" : request.selectionChanged ? "批准实际资源，仅此任务" : "批准，仅此任务"} variant="primary" disabled={busy(mutation) || !!error || !!problem || !source?.enabled || snapshot.settings.paused || request.selectionChanged === true && page.confirmedDifference !== selectionConfirmationKey(request)} onPress={() => void run(mutation, async () => {
        const current = snapshotRef.current && activeRequest(snapshotRef.current, request.requestId); if (!current) throw new Error("请求已结束或到期");
        if (current.selectionRevision !== request.selectionRevision || selectionConfirmationKey(current) !== selectionConfirmationKey(request)) throw new Error("实际资源已变化，请重新核对");
        await approveRequest(api, current, page.confirmedDifference === selectionConfirmationKey(current));
        if (mounted.current) showToast("已批准当前任务，将重新核验资源后继续", "success");
        if (isCurrentPage(page.key)) back();
      })} />
      <ActionButton label="拒绝" variant="danger" disabled={!active || busy(mutation)} onPress={() => void run(mutation, async () => {
        const current = snapshotRef.current && activeRequest(snapshotRef.current, request.requestId); if (!current) throw new Error("请求已结束或到期");
        const result = await api.decideRequest({ requestId: current.requestId, selectionRevision: current.selectionRevision, decision: "denied", acceptSelectionChange: false });
        if (result.state !== "denied") throw new Error("请求未被拒绝，请查看实际状态");
        if (mounted.current) showToast("已拒绝当前请求", "info");
        if (isCurrentPage(page.key)) back();
      })} />
    </Footer> : null;
  } else if (page.kind === "tasks") {
    title = "当前任务";
    content = <PageScroll><ControlSection>{snapshot.tasks.length ? snapshot.tasks.map((task) => <View key={task.taskId}>
      <ControlRow title={sourceName(task.sourceId)} subtitle={task.summary} value={taskStateLabel(task.state)} />
      {task.generation !== undefined && (task.state === "paused_user" ? api.resumeTask : api.pauseTask) ? <View style={{ padding: 16, paddingTop: 0 }}>
        <ActionButton label={task.state === "paused_user" ? "继续此任务" : "暂停此任务"} disabled={busy("task:" + task.taskId) || task.state === "paused_user" && (snapshot.settings.paused || !snapshot.sources.find((source) => source.sourceId === task.sourceId)?.enabled)} onPress={() => void run("task:" + task.taskId, async () => {
          const current = snapshotRef.current?.tasks.find((row) => row.taskId === task.taskId);
          if (!current || current.generation !== task.generation || current.state !== task.state) throw new Error("任务状态已变化，请刷新后重试");
          if (task.state === "paused_user") { await api.resumeTask!(task.taskId, task.generation!); if (mounted.current) showToast("已通知原任务重新核验并继续；不会重放旧操作", "info"); }
          else { await api.pauseTask!(task.taskId, task.generation!); if (mounted.current) showToast("任务已暂停；已发生的操作无法回滚", "info"); }
        })} />
        {task.state === "paused_user" ? <ControlNote>保留原任务与到期时间。继续后将重新核验授权和当前界面，暂停前的操作不会自动重放。</ControlNote> : null}
      </View> : null}
      <View style={{ padding: 16, paddingTop: 0 }}><ActionButton label={task.controlsUi ? "停止当前控制任务" : "停止此任务"} variant="danger" disabled={busy("task:" + task.taskId)} onPress={() => void run("task:" + task.taskId, async () => { await api.stopTask(task.taskId); if (mounted.current) showToast("已停止任务；已发生的操作无法回滚", "info"); })} /></View>
    </View>) : <ControlNote>当前没有活动任务</ControlNote>}</ControlSection></PageScroll>;
  } else if (page.kind === "policy") {
    title = "执行策略";
    content = <PageScroll><ControlSection><ControlToggle label="最终提交前确认" value={snapshot.settings.confirmFinalSubmission} disabled={busy("settings:submission")} onChange={(confirmFinalSubmission) => void run("settings:submission", () => api.updateSettings({ confirmFinalSubmission }))} />
      <ControlNote>关闭时，在授权范围内自动执行，包括应用内最终提交。开启后，本机助手和电脑任务均受约束。</ControlNote>
      <ControlNote>{snapshot.submissionAdapters.length ? "已验证流程：" + snapshot.submissionAdapters.join("、") + "。其他无法验证的相关步骤需要人工接管。" : "当前没有已验证的提交适配器；开启后，无法验证的相关步骤需要人工接管。"}</ControlNote>
    </ControlSection></PageScroll>;
  } else if (page.kind === "audit") {
    title = "数据与访问记录";
    content = <ControlList key={page.key} data={[...snapshot.audit].reverse()} itemKey={(row) => row.auditId} empty="暂无访问记录" header={<ControlNote>屏幕、文件等数据可能发送到来源指定的模型或电脑；停止、撤销无法追回已发送内容。</ControlNote>}
      renderItem={(row) => <ControlRow title={row.resourceSummary} subtitle={sourceName(row.sourceId) + " · " + new Date(row.at).toLocaleString() + "\n" + actionSummary(row.actions) + " · " + row.decision + " · " + row.result} />} />;
  } else {
    title = "旧目录待迁移";
    content = <PageScroll><ControlNote>原目录只作为迁移提示。请为具体来源重新选择目录并核对权限；旧全局授权不会自动继承，永久删除默认关闭。</ControlNote>
      <ControlSection>{snapshot.migrationDirectories?.map((directory, index) => <ControlRow key={index} title={directory.displayName} subtitle={directory.mode === "rw" ? "原范围：读写" : "原范围：只读"} value={directory.available ? "系统访问可用" : "系统访问不可用"} />)}</ControlSection>
      <ActionButton label="选择控制来源" onPress={() => push({ kind: "sources" })} />
    </PageScroll>;
  }
  return <View style={{ flex: 1, backgroundColor: colors.bg, ...screenEdges(insets) }}>
    <TopBar>
      <TopBarBackButton label={pages.length > 1 ? "返回上一级" : "返回设置"} onPress={back} />
      <TopBarTitle title={title} titleLines={2} />
      <ActionButton label={busy("refresh") ? "刷新中" : "刷新"} disabled={busy("refresh")} onPress={() => void run("refresh", async () => { await reload(); })} />
    </TopBar>
    {error && snapshot ? <View style={{ padding: 12 }}><ControlBody muted>{error}。当前状态未知，请刷新后再保存。</ControlBody></View> : null}
    <View key={page.key} style={{ flex: 1 }}>{content}</View>{footer}<ToastHost bottomOffset={insets.bottom + 72} />
  </View>;
}
function PendingRequestsCard({ requests, sourceName, onOpen, onAll }: {
  requests: readonly DeviceControlRequest[];
  sourceName: (id: string) => string;
  onOpen: (request: DeviceControlRequest) => void;
  onAll: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return <View accessibilityLiveRegion="polite" style={{ borderRadius: 16, borderWidth: 1, borderColor: colors.warn, backgroundColor: colors.bgElevated, overflow: "hidden" }}>
    <Pressable accessibilityRole="button" accessibilityLabel="待授权请求" onPress={onAll}
      style={({ pressed }) => ({ minHeight: 52, paddingHorizontal: 16, paddingVertical: 12, flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: pressed ? colors.bgRow : undefined })}>
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: colors.warn }} />
      <Text style={text(fonts.body, { color: colors.text, weight: "600", flex: 1 })}>待授权请求</Text>
      <Text style={text(fonts.small, { color: colors.warn, weight: "600" })}>{requests.length} 项</Text>
      <ChevronRightIcon size={16} color={colors.textTertiary} />
    </Pressable>
    {requests.slice(0, 2).map((request) => <Pressable key={request.requestId}
      accessibilityRole="button" accessibilityLabel={`处理 ${sourceName(request.sourceId)} 的授权请求：${request.targetSummary}`}
      onPress={() => onOpen(request)}
      style={({ pressed }) => ({ minHeight: 76, paddingHorizontal: 16, paddingVertical: 12, gap: 4, borderTopWidth: 1, borderTopColor: colors.hairline, backgroundColor: pressed ? colors.bgRow : undefined })}>
      <Text style={text(fonts.small, { color: colors.textSecondary })}>{sourceName(request.sourceId)}</Text>
      <Text style={text(fonts.body, { color: colors.text, weight: "500", lineHeight: Math.round(fonts.body * 1.53) })}>{request.targetSummary}</Text>
      <Text style={text(fonts.small, { color: colors.textSecondary, lineHeight: Math.round(fonts.small * 1.55) })}>{actionSummary(request.actions)} · 仅此任务</Text>
    </Pressable>)}
  </View>;
}
function PageScroll({ children }: { children: ReactNode }) {
  const frame = useLayoutFrame();
  const items = Children.toArray(children);
  const body = frame.twoColumns && items.length > 1 ? (() => {
    const mid = Math.ceil(items.length / 2);
    const column = (columnChildren: ReactNode[]) => <View style={{ flex: 1, minWidth: 0, gap: 20 }}>{columnChildren}</View>;
    return <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 16 }}>{column(items.slice(0, mid))}{column(items.slice(mid))}</View>;
  })() : children;
  return <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, gap: 20, paddingBottom: 32 }}>{body}</ScrollView>;
}
function Footer({ children }: { children: ReactNode }) {
  const colors = useCodexColors();
  const insets = useScreenInsets();
  return <View style={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: Math.max(24, insets.bottom + 12), gap: 8, borderTopWidth: 1, borderTopColor: colors.hairline, backgroundColor: colors.bg }}>{children}</View>;
}
