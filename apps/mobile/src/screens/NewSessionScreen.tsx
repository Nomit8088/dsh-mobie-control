import { CAP_ATTACHMENT, CAP_SESSION_REFERENCES, CAP_WORKSPACE_LIST, type ControlCatalog, type HostCommandSummary, type HostSkillSummary } from "@dsh-mobile/protocol";
import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from "react";
import { Alert, Keyboard, Pressable, ScrollView, Text, type TextInput, View } from "react-native";
import { DEFAULT_ATTACHMENT_LIMITS } from "../attachments/limits.ts";
import { evaluateComposerTextChange } from "../attachments/long-text.ts";
import { createTextAttachment, pickFromCamera, pickFromFiles, pickFromLibrary, readPickedAttachmentBytes } from "../attachments/picker.ts";
import type { AttachmentUploadState } from "../attachments/types.ts";
import { composerPrompt, isDraftSkillName } from "../chat/draft.ts";
import { rankInputCandidates, replaceTrigger, type InputTrigger } from "../chat/input-trigger.ts";
import { ComposerSuggestions, type ComposerSuggestion } from "../ui/codex/ComposerSuggestions.tsx";
import { useComposerTrigger } from "../ui/hooks/useComposerTrigger.ts";
import { useComposerReferences } from "../ui/hooks/useComposerReferences.ts";
import type { NewSessionDraft, NewSessionDraftTarget } from "../chat/new-session-draft.ts";
import { PlatformBusinessRpcError } from "../protocol/platform-client.ts";
import { NewSessionTeamError, type PlatformBusinessState, type PlatformBusinessStore } from "../store/platform-business.ts";
import { platformScopeMatches } from "../store/platform-scope.ts";
import { NewSessionAttachments } from "../ui/codex/NewSessionAttachments.tsx";
import { CodexComposer, ComposerIconButton } from "../ui/codex/Composer.tsx";
import { ActionButton, Hint, Pill, text } from "../ui/codex/Primitives.tsx";
import { SessionCommandPicker, type SessionCommandTab } from "../ui/codex/SessionCommandPicker.tsx";
import { SessionModelPicker, modelEffortLabel } from "../ui/codex/SessionModelPicker.tsx";
import { PermissionPresetIcon, SessionPermissionPicker, SessionPresetPicker } from "../ui/codex/SessionPermissionPicker.tsx";
import { permissionIconKind, permissionOptionLabel, presetOptionLabel } from "../ui/codex/session-permissions.ts";
import { CodexSheet, SheetRow } from "../ui/codex/Sheet.tsx";
import { AlertCircleIcon, CameraIcon, ChevronDownIcon, CloseIcon, FileIcon, FolderIcon, GalleryIcon, KeyboardIcon, LockIcon, PersonGroupIcon, SparkIcon } from "../ui/codex/icons.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { ToastHost } from "../ui/components/ToastHost.tsx";
import { KeyboardViewport } from "../ui/hooks/KeyboardViewport.tsx";
import { MessageColumn } from "../ui/hooks/MessageColumn.tsx";
import { useKeyboardOpen } from "../ui/hooks/useLayoutFrame.ts";
import { screenEdges, useScreenInsets } from "../ui/hooks/useScreenInsets.ts";
import { TopBar, TopBarBackButton } from "../ui/codex/TopBar.tsx";

const EMPTY_DRAFT: NewSessionDraft = { text: "", attachments: [] };
type Catalog<T> = { items?: T; loading?: boolean; error?: string };

function failureLabel(error: unknown, fallback: string): string {
  const rpcError = error instanceof PlatformBusinessRpcError ? error : undefined;
  const details = rpcError?.details;
  const reason = typeof details?.reason === "string" ? details.reason : undefined;
  const observed = typeof details?.observedEnabled === "boolean"
    ? `（宿主当前：${details.observedEnabled ? "已开启" : "已关闭"}）`
    : "";
  const upstreamCode = typeof details?.upstreamCode === "string" && details.upstreamCode.length <= 64 && details.upstreamCode !== rpcError?.code
    ? ` [${details.upstreamCode}]`
    : "";
  switch (rpcError?.code) {
    case "permission/denied":
      if (reason === "not-exclusive") return "仅独占实例的所有者可执行此操作，草稿已保留。";
      if (reason === "not-owner") return "当前账号不是此电脑的固定所有者，草稿已保留。";
      if (reason === "missing-permission") return "当前账号缺少执行此操作所需的权限，草稿已保留。";
      return "这台电脑当前未授权此操作，草稿已保留。";
    case "protocol/unsupported-capability":
      if (reason === "not-negotiated") return "连接能力已变化，请重新连接电脑后再试。";
      return "这台电脑当前不支持此操作。";
    case "control/operation-failed":
      if (reason === "readback-mismatch") return `电脑上的设置与所选值不一致，请重新选择或改用默认。${observed}`;
      if (reason === "invalid-readback") return "电脑返回的设置异常，请在电脑上核对。";
      if (reason === "host-rejected") return `电脑拒绝了此设置。${observed}${upstreamCode}`;
      return `电脑未能确认设置。${observed}${upstreamCode}`;
    case "internal/upstream-error": return `电脑端服务异常，草稿已保留。${upstreamCode}`;
    case "session/not-found": case "resource/not-found": return "暂时无法访问这个会话，草稿已保留。";
    case "skill/unavailable": return "这项技能在新会话中不可用。可以更换或移除技能后发送。";
    case "control/model-unavailable": return "电脑未能确认所选模型。可以重试或改用电脑默认模型。";
    case "control/permission-unavailable": return "电脑未能确认所选权限预设。可以重试或改用电脑默认权限。";
    case "control/invalid-permission": return "所选权限预设不可用，请更换或使用默认权限。";
    case "control/preset-unavailable":
    case "agent-preset/not-found": return "所选 Agent 预设不可用。可以更换或使用电脑默认预设。";
    case "agent-preset/locked": return "会话已开始，Agent 预设不可修改。";
    case "operation/unknown": case "transport/request-timeout":
      if (reason === "state-applied-with-error") return `设置已变更，但保存或确认失败，请核对后重试。${observed}${upstreamCode}`;
      return `电脑尚未确认操作结果，草稿已保留。${observed}${upstreamCode}`;
    default: return fallback;
  }
}

function teamFailureDetail(error: unknown) {
  if (error instanceof PlatformBusinessRpcError && ["session/not-found", "resource/not-found"].includes(error.code)) return undefined;
  return failureLabel(error, "请检查电脑连接后再试。");
}

export function NewSessionScreen({ business, state, target, computerTitle, onChangeTarget, onClose, onBusyChange }: {
  business: PlatformBusinessStore;
  state: PlatformBusinessState;
  target: NewSessionDraftTarget;
  computerTitle?: string | undefined;
  /** Retarget the draft to another workspace (parent remounts on the new draft key). */
  onChangeTarget: (target: NewSessionDraftTarget) => void;
  onClose: () => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();
  const keyboardOpen = useKeyboardOpen();
  const inputRef = useRef<ComponentRef<typeof TextInput>>(null);
  const [viewportHeight, setViewportHeight] = useState(0);
  const mounted = useRef(false);
  const latest = useRef(EMPTY_DRAFT);
  const action = useRef(false);
  const promptedWorkspace = useRef(false);
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [sheet, setSheet] = useState<"attachments" | "model" | "permission" | "preset" | "team" | "catalog" | "workspace" | null>(null);
  const [initialCommand, setInitialCommand] = useState<string>();
  const catalogTrigger = useRef<{ at: InputTrigger; value: string } | undefined>(undefined);
  const [models, setModels] = useState<Catalog<ControlCatalog>>({});
  const loadedCatalog = useRef(false);
  const [skills, setSkills] = useState<Catalog<readonly HostSkillSummary[]>>({});
  const [commands, setCommands] = useState<Catalog<readonly HostCommandSummary[]>>({});
  const [commandError, setCommandError] = useState<{ name: string; message: string }>();
  const [uploads, setUploads] = useState<Record<string, AttachmentUploadState>>({});
  const [teamFailure, setTeamFailure] = useState<{ detail: string | undefined }>();
  const [notice, setNotice] = useState("");
  const [storageNotice, setStorageNotice] = useState("");
  const [sent, setSent] = useState(false);
  const owner = state.active;
  const allowed = business.canAccessNewSessionDraft(target);
  const sameHost = owner !== null && platformScopeMatches(owner, target.scope);
  const connected = allowed && sameHost && state.caps.length > 0;
  const online = connected ? state.caps : [];
  const hasWorkspaceCap = online.includes(CAP_WORKSPACE_LIST);
  const workspaces = state.workspaces;
  const selectedWorkspace = target.workspaceId !== null && workspaces?.some(row => row.workspaceId === target.workspaceId) === true;
  // Force an explicit workspace choice only when the host exposes workspaces: a session
  // must not silently land in "Ungrouped" (protocol §5.9.2). A host with no registry
  // (or an empty one) keeps the flat, ungrouped create path.
  const needsWorkspace = hasWorkspaceCap && workspaces !== null && workspaces.length > 0;
  const currentWorkspaceLabel = target.workspaceLabel ?? workspaces?.find(row => row.workspaceId === target.workspaceId)?.title
    ?? (needsWorkspace ? "请选择工作区" : "未分组");
  const canCreate = connected && state.canCreate && (!hasWorkspaceCap || workspaces !== null)
    && (!needsWorkspace || selectedWorkspace);
  const canSend = online.includes("session/send") && (draft.sessionId !== undefined || canCreate);
  const canReadModels = online.includes("control/catalog") && online.includes("session/settings/get") && online.includes("session/settings/update");
  const canUseModel = canReadModels && models.items?.canSelectModel !== false;
  const canUsePreset = canReadModels && models.items?.canSelectPreset !== false;
  const canUsePermission = canReadModels && models.items?.canSelectPermission !== false;
  const presetOptions = models.items?.presets ?? [];
  const permissionOptions = models.items?.permissions ?? [];
  const showPresetControl = Boolean((models.items?.canSelectPreset && presetOptions.length > 0) || draft.preset);
  const showPermissionControl = Boolean((models.items?.canSelectPermission && permissionOptions.length > 0) || draft.permission);
  const canUseTeam = state.mode === "exclusive" && online.includes("session/team/get") && online.includes("session/team/update");
  const showTeamControl = canUseTeam || draft.teamEnabled !== undefined;
  const teamLabel = draft.teamEnabled === undefined ? "默认" : draft.teamEnabled ? "开启" : "关闭";
  const permissionKind = permissionIconKind(draft.permission);
  const permissionHighRisk = permissionKind === "full-access";
  const permissionLabel = { "full-access": "完全访问", "read-only": "只读", "workspace-write": "工作区写入", "auto-review": "自动审核",
    default: "默认权限", unknown: permissionOptionLabel(draft.permission, permissionOptions) }[permissionKind];
  const canUseSkills = online.includes("skill/list");
  const canUseCommands = online.includes("command/list");
  const skillPreset = draft.sessionId === undefined ? draft.preset : undefined;
  const muted = text(fonts.small, { color: colors.textSecondary });

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  function loadDraft() {
    setStorageNotice("");
    void business.loadNewSessionDraft(target).then(value => {
      if (!mounted.current) return;
      latest.current = value ?? EMPTY_DRAFT;
      setDraft(latest.current);
      setReady(true);
    }).catch(() => { if (mounted.current) setStorageNotice("暂时无法读取本机草稿。"); });
  }

  useEffect(() => { loadDraft(); }, [business, target]);
  useEffect(() => { setUploads({}); }, [owner]);
  // Opened from "All workspaces": prompt for an explicit workspace once, so a new
  // session never silently lands in "Ungrouped".
  useEffect(() => {
    if (!ready || promptedWorkspace.current) return;
    if (needsWorkspace && !selectedWorkspace) {
      promptedWorkspace.current = true;
      setSheet("workspace");
    }
  }, [ready, needsWorkspace, selectedWorkspace]);

  const save = async (value: NewSessionDraft, debounceMs = 0) => {
    latest.current = value;
    if (mounted.current) setDraft(value);
    try {
      await business.saveNewSessionDraft(target, value, debounceMs);
      if (mounted.current && latest.current === value) setStorageNotice("");
    } catch (error) {
      if (mounted.current && latest.current === value) setStorageNotice("本机草稿保存失败，内容仍在当前编辑页。");
      throw error;
    }
  };
  const edit = (value: NewSessionDraft) => { void save(value, 250).catch(() => {}); };
  const close = () => { if (!action.current) { Keyboard.dismiss(); onClose(); } };
  const closeSheet = () => { if (!action.current) setSheet(null); };
  const selectSheet = (value: typeof sheet) => {
    if (!ready || action.current || sent || draft.pending) return;
    Keyboard.dismiss();
    setNotice("");
    setSheet(value);
  };
  const run = (work: () => Promise<void>, fallback: string) => {
    if (action.current || !ready || !business.canAccessNewSessionDraft(target)) return;
    action.current = true;
    onBusyChange(true);
    setBusy(true);
    setNotice("");
    void work().catch(error => {
      if (!mounted.current) return;
      if (error instanceof NewSessionTeamError) setTeamFailure({ detail: teamFailureDetail(error) });
      else setNotice(failureLabel(error, fallback));
    }).finally(() => {
      action.current = false;
      onBusyChange(false);
      if (mounted.current) { setBusy(false); setSending(false); }
    });
  };

  const loadModels = () => {
    if (!canReadModels || models.loading) return;
    setModels({ loading: true });
    void business.loadNewSessionModels(target).then(items => { if (mounted.current) setModels({ items }); })
      .catch(error => { if (mounted.current) setModels({ error: failureLabel(error, "暂时无法读取模型目录") }); });
  };
  useEffect(() => {
    if (!connected) {
      loadedCatalog.current = false;
      return;
    }
    if (canReadModels && !loadedCatalog.current && !models.items && !models.loading) {
      loadedCatalog.current = true;
      loadModels();
    }
  }, [connected, canReadModels]);

  useEffect(() => {
    setSkills({});
  }, [draft.sessionId, draft.preset, target.workspaceId]);

  const loadCatalog = (kind: SessionCommandTab, sessionId = latest.current.sessionId) => {
    if (kind === "commands") {
      if (!canUseCommands || sessionId === undefined) return;
      setCommands({ loading: true });
      void business.listNewSessionCommands(target, sessionId).then(items => { if (mounted.current) setCommands({ items }); })
        .catch(error => { if (mounted.current) setCommands({ error: failureLabel(error, "暂时无法读取命令目录") }); });
      return;
    }
    if (!canUseSkills) return;
    const requestedPreset = sessionId === undefined ? latest.current.preset : undefined;
    setSkills({ loading: true });
    void business.listNewSessionSkills(target, sessionId, requestedPreset).then(items => {
      if (!mounted.current) return;
      if ((latest.current.sessionId === undefined ? latest.current.preset : undefined) !== requestedPreset) return;
      setSkills({ items });
    })
      .catch(error => {
        if (!mounted.current) return;
        if ((latest.current.sessionId === undefined ? latest.current.preset : undefined) !== requestedPreset) return;
        setSkills({ error: failureLabel(error, "暂时无法读取技能目录") });
      });
  };

  const openCatalogCommand = (command: HostCommandSummary, at: InputTrigger) => {
    catalogTrigger.current = { at, value: latest.current.text };
    setInitialCommand(command.name);
    setCommandError(undefined);
    selectSheet("catalog");
  };
  const add = (pick: typeof pickFromFiles) => run(async () => {
    const limits = DEFAULT_ATTACHMENT_LIMITS;
    const maxCount = limits.maxCount - latest.current.attachments.length;
    if (maxCount === 0) { setNotice(`每条消息最多添加 ${limits.maxCount} 个附件。`); return; }
    const result = await pick({ limits, maxCount });
    if (!mounted.current || !business.canAccessNewSessionDraft(target)) return;
    if (result.attachments.length > 0) {
      setSheet(null);
      await save({ ...latest.current, attachments: [...latest.current.attachments, ...result.attachments] });
    }
    if (result.error) setNotice(result.error);
  }, "暂时无法保存所选附件。");
  const accepted = async () => {
    if (mounted.current) { setSent(true); setDraft(EMPTY_DRAFT); }
    latest.current = EMPTY_DRAFT;
    await business.saveNewSessionDraft(target, null).catch(() => {
      if (mounted.current) setStorageNotice("电脑已接收首条消息，本机草稿未能清除。");
    });
  };
  const send = () => run(async () => {
    setSending(true);
    setUploads(previous => Object.fromEntries(Object.entries(previous).filter(([, update]) => update.status === "uploaded")));
    Keyboard.dismiss();
    let uploadFailed = false;
    const outcome = await business.sendNewSessionDraft(target, latest.current, {
      save, accepted, readAttachment: readPickedAttachmentBytes,
      onUpload: update => {
        uploadFailed = update.status === "failed";
        if (mounted.current) setUploads(previous => ({ ...previous, [update.localId]: update }));
      },
    }).catch(error => {
      // The failed tile already explains the unsent message and offers recovery.
      if (!uploadFailed) throw error;
    });
    if (!mounted.current || uploadFailed) return;
    if (outcome === "opened") {
      onClose();
    } else setNotice("电脑已接收首条消息。可以返回并刷新会话列表。");
  }, "未能完成发送。请检查连接或附件后重试。");

  const retryTeam = () => run(async () => {
    Keyboard.dismiss();
    try {
      await business.checkNewSessionTeam(target, latest.current);
      if (!mounted.current) return;
      setTeamFailure(undefined);
      setNotice("Team 状态已确认。点发送继续。");
    } catch (error) {
      if (mounted.current) setTeamFailure({ detail: teamFailureDetail(error) });
    }
  }, "未能确认 Team 状态。");

  const prepare = () => run(async () => {
    try {
      const { sessionId } = await business.prepareNewSession(target, latest.current, save);
      if (!mounted.current) return;
      loadCatalog("commands", sessionId);
      loadCatalog("skills", sessionId);
    } catch (error) {
      if (mounted.current && latest.current.pending) setSheet(null);
      throw error;
    }
  }, "暂时无法创建会话，草稿已保留。");
  const check = () => run(async () => {
    const result = await business.checkNewSessionOperation(target, latest.current, save, accepted);
    if (!mounted.current) return;
    if (result === "opened") { onClose(); return; }
    setNotice({ sent: "电脑已接收首条消息。", confirmed: "电脑已确认原操作。", failed: "电脑确认原操作失败，可以重试。", unknown: "电脑尚未确认原操作，可以稍后核对。" }[result]);
  }, "暂时无法核对结果。请在电脑端查看此会话或稍后重试。");
  const clearPending = () => Alert.alert("已在电脑上核对？", "只有确认原操作没有执行后，才恢复提交。再次提交会产生新的操作。", [
    { text: "取消", style: "cancel" },
    { text: "确认未执行", onPress: () => {
      if (!mounted.current || action.current || !latest.current.pending) return;
      const { pending: _pending, ...value } = latest.current;
      edit(value);
      setNotice("");
    } },
  ]);
  const insertSkill = (item: HostSkillSummary, at?: InputTrigger) => {
    if (!isDraftSkillName(item.name) || item.commandConflict || action.current || latest.current.pending) return;
    const body = at ? replaceTrigger(latest.current.text, at, "") : latest.current.text;
    if (composerPrompt(body, item.name).length > 4000) { setNotice("请缩短正文后再添加技能。"); return; }
    if (at) composerTrigger.replace(at, "");
    edit({ ...latest.current, text: body, skill: item.name });
    if (!at) setSheet(null);
  };
  const removeModel = () => { const { model: _model, ...value } = latest.current; edit(value); setSheet(null); };
  const removePreset = () => { const { preset: _preset, ...value } = latest.current; edit(value); setSheet(null); };
  const removePermission = () => { const { permission: _permission, ...value } = latest.current; edit(value); setSheet(null); };
  const setTeamPreset = (teamEnabled: boolean | undefined) => {
    if (action.current || latest.current.pending) return;
    setTeamFailure(undefined);
    if (teamEnabled === undefined) {
      const { teamEnabled: _team, ...value } = latest.current;
      edit(value);
      if (value.sessionId) setNotice("将沿用电脑当前的 Team 设置。点发送继续。");
    } else {
      edit({ ...latest.current, teamEnabled });
    }
    setSheet(null);
  };
  const removeSkill = () => { const { skill: _skill, ...value } = latest.current; edit(value); };
  const removeAttachment = (id: string) => {
    if (action.current || latest.current.pending) return;
    edit({ ...latest.current, attachments: latest.current.attachments.filter(item => item.localId !== id) });
    setNotice("");
  };
  const prompt = composerPrompt(draft.text, draft.skill);
  const editingDisabled = busy || !ready || Boolean(draft.pending) || sent;
  const composerTrigger = useComposerTrigger(draft.text, allowed && !editingDisabled && sheet === null,
    canUseSkills && (!canUseCommands || draft.sessionId === undefined) ? "skills" : "commands");
  const trigger = composerTrigger.trigger;
  const catalogSource = trigger?.mark === "/" ? composerTrigger.source : undefined;
  useEffect(() => {
    if (catalogSource === "commands" && !commands.items && !commands.loading) loadCatalog("commands");
    if (catalogSource === "skills" && !skills.items && !skills.loading) loadCatalog("skills");
  }, [catalogSource, draft.sessionId, skillPreset, owner, canUseCommands, canUseSkills]);
  const references = useComposerReferences(trigger, JSON.stringify([owner?.connectionGeneration, draft.sessionId]),
    draft.sessionId !== undefined && online.includes(CAP_SESSION_REFERENCES),
    (query, quoted, signal) => business.listNewSessionReferences(target, draft.sessionId, query, quoted, signal));
  const suggestions = (() => {
    if (!trigger) return undefined;
    const needsSession = draft.sessionId === undefined;
    const prepareAction = canCreate && needsSession ? { label: "创建会话并加载候选", onPress: prepare } : undefined;
    if (trigger.mark === "@") return <ComposerSuggestions source="references" onSource={composerTrigger.setSource}
      onClose={composerTrigger.dismiss} loading={references.loading} message={references.message}
      action={online.includes(CAP_SESSION_REFERENCES) ? prepareAction : undefined}
      items={references.candidates.map(item => ({ key: `${item.kind}:${item.mention}`, name: item.label,
        description: item.kind === "directory" ? "工作区目录" : item.kind === "session" ? "会话" : "工作区文件",
        onPick: () => {
          const suffix = item.kind === "directory" || /^\s/u.test(draft.text.slice(trigger.end)) ? "" : " ";
          const mention = item.mention + suffix;
          if (draft.text.length - (trigger.end - trigger.start) + mention.length > 4000) {
            setNotice("草稿空间不足，未插入引用。");
            return;
          }
          edit({ ...latest.current, text: composerTrigger.replace(trigger, mention, item.kind !== "directory") });
        } }))} />;
    const showCommands = composerTrigger.source === "commands";
    const reading = showCommands ? commands : skills;
    const available = showCommands ? canUseCommands : canUseSkills;
    const requiresSession = showCommands && needsSession;
    const label = showCommands ? "命令" : "技能";
    const items: ComposerSuggestion[] = showCommands ? rankInputCandidates((commands.items ?? []).filter(item => trigger.leading || item.hint === undefined), trigger.query)
      .map(item => ({ key: item.name, name: `/${item.name}`, description: item.description,
        disabled: item.attachments || !online.includes("command/execute"), onPick: () => openCatalogCommand(item, trigger) })) :
      rankInputCandidates(skills.items ?? [], trigger.query).map(item => ({ key: item.name, name: `/${item.name}`, description: item.description,
        disabled: item.commandConflict, onPick: () => insertSkill(item, trigger) }));
    return <ComposerSuggestions source={composerTrigger.source} onSource={composerTrigger.setSource} onClose={composerTrigger.dismiss}
      items={available && !requiresSession ? items : []} loading={available && !requiresSession && reading.loading}
      message={!available ? `此电脑未提供${label}目录` : requiresSession ? "创建会话后可读取命令目录（宿主命令依赖会话实例）" : reading.error ??
        (reading.items && items.length === 0 ? `没有匹配的${label}` : undefined)}
      action={available && requiresSession ? prepareAction : reading.error ? { label: "重试", onPress: () => loadCatalog(composerTrigger.source) } : undefined} />;
  })();
  const selectedModel = models.items?.models.find(model => model.provider === draft.model?.provider && model.model === draft.model.model);
  const promptReady = prompt.length <= 4000 && Boolean(prompt || draft.attachments.length)
    && (!draft.attachments.length || online.includes(CAP_ATTACHMENT)) && (!draft.skill || canUseSkills)
    && (!draft.model || canUseModel)
    && (!draft.preset || canUsePreset)
    && (!draft.permission || canUsePermission)
    && (draft.teamEnabled === undefined || canUseTeam);

  // A created session already belongs to a workspace; the draft cannot be retargeted after that.
  const workspaceLocked = busy || !ready || Boolean(draft.pending) || sent || draft.sessionId !== undefined;
  const chooseWorkspace = (row: { workspaceId: string; title: string }) => {
    if (workspaceLocked || row.workspaceId === target.workspaceId) { setSheet(null); return; }
    const nextTarget: NewSessionDraftTarget = { ...target, workspaceId: row.workspaceId, workspaceLabel: row.title || row.workspaceId };
    setSheet(null);
    setNotice("");
    action.current = true;
    onBusyChange(true);
    const carry = latest.current;
    const meaningful = carry.text.trim() !== "" || carry.attachments.length > 0
      || carry.model !== undefined || carry.preset !== undefined || carry.permission !== undefined || carry.teamEnabled !== undefined || carry.skill !== undefined;
    void (async () => {
      // Move what the user already typed into the chosen workspace's draft so switching
      // never wipes it. An empty editor keeps whatever draft that workspace already had.
      let toSave: NewSessionDraft = carry;
      if (!meaningful) {
        const existing = await business.loadNewSessionDraft(nextTarget).catch(() => null);
        if (existing) toSave = existing;
      }
      await business.saveNewSessionDraft(nextTarget, toSave);
      if (meaningful) await business.saveNewSessionDraft(target, null).catch(() => undefined);
    })().then(() => {
      if (!mounted.current) { action.current = false; onBusyChange(false); return; }
      action.current = false;
      onBusyChange(false);
      onChangeTarget(nextTarget);
    }).catch(() => {
      action.current = false;
      onBusyChange(false);
      if (mounted.current) setNotice("切换工作区失败，已保留当前内容。");
    });
  };

  const failedIndex = draft.attachments.findIndex(item => uploads[item.localId]?.status === "failed");
  const failed = draft.attachments[failedIndex];
  const uploading = draft.attachments.findIndex(item => uploads[item.localId]?.status === "uploading");
  const sendEnabled = canSend && promptReady && !teamFailure;
  const retryUpload = () => Alert.alert("重试并发送？", "上传完成后将发送当前首条消息和全部附件。", [
    { text: "取消", style: "cancel" },
    { text: "重试并发送", onPress: () => { if (mounted.current && latest.current === draft && sendEnabled && !editingDisabled) send(); } },
  ]);
  const bottomInset = keyboardOpen ? metrics.space.xs : insets.bottom;
  const available = viewportHeight - bottomInset;
  const tileSize = viewportHeight && available < 300 ? 48 : 64;
  const foldTray = keyboardOpen && viewportHeight > 0 && available < 180 && draft.attachments.length > 0;
  // Keep room for the fixed toolbar and at least two lines before giving space to hints.
  const trayHeight = draft.attachments.length ? tileSize + 16 : 0;
  const headerLimit = viewportHeight ? Math.max(0, Math.min(available * 0.48, available - trayHeight - 138)) : 260;
  const presetLabel = presetOptionLabel(draft.preset, presetOptions);
  const option = (kind: "preset" | "permission" | "team", label: string, accessible: string, icon: ReactNode) => {
    const danger = kind === "permission" && permissionHighRisk;
    const active = kind === "team" && draft.teamEnabled === true;
    const ink = danger ? colors.danger : active ? colors.replyActionInk : colors.text;
    return <Pressable accessibilityRole="button" accessibilityLabel={accessible} disabled={editingDisabled}
      onPress={() => { selectSheet(kind); if (kind !== "team" && !models.items) loadModels(); }}
      style={({ pressed }) => ({ flex: 1, minWidth: 0, minHeight: 44, justifyContent: "center", opacity: pressed ? 0.7 : 1 })}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", paddingHorizontal: 4, minHeight: 36,
        gap: 3, borderRadius: 12, backgroundColor: danger ? colors.dangerSoft : active ? colors.replyActionTint : colors.v2Soft }}>
        {icon}
        <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} style={text(fonts.small, { color: ink, weight: "600", flexShrink: 1 })}>{label}</Text>
        <ChevronDownIcon color={ink} size={10} />
      </View>
    </Pressable>;
  };
  const controls = <>
    <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm, minHeight: 44, paddingHorizontal: metrics.space.xs }}>
      <Pressable accessibilityRole={hasWorkspaceCap ? "button" : "text"} accessibilityLabel={`工作区，${currentWorkspaceLabel}${draft.sessionId ? "，已锁定" : ""}`}
        disabled={!hasWorkspaceCap || workspaceLocked} onPress={() => selectSheet("workspace")}
        style={({ pressed }) => ({ flex: 1, minWidth: 0, minHeight: 44, flexDirection: "row", alignItems: "center", gap: metrics.space.sm, opacity: pressed ? 0.7 : 1 })}>
        <FolderIcon color={colors.replyActionInk} size={19} />
        <Text numberOfLines={1} style={text(fonts.body, { color: needsWorkspace && !selectedWorkspace ? colors.warn : colors.text, weight: "600", flexShrink: 1 })}>{currentWorkspaceLabel}</Text>
        {draft.sessionId ? <LockIcon color={colors.textSecondary} size={14} /> : hasWorkspaceCap && <ChevronDownIcon color={colors.textSecondary} />}
      </Pressable>
      <View style={{ flexDirection: "row", alignItems: "center", maxWidth: "35%", gap: 5 }}>
        <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: connected ? colors.online : colors.textFaint }} />
        <Text numberOfLines={1} style={[muted, { flexShrink: 1 }]}>{computerTitle || target.hostLabel}</Text>
      </View>
    </View>
    {(showPresetControl || showPermissionControl || showTeamControl) && <View style={{ flexDirection: "row", gap: 6 }}>
      {showPresetControl && option("preset", presetLabel, `Agent 预设，${presetLabel}`, <SparkIcon size={15} color={colors.text} />)}
      {showPermissionControl && option("permission", permissionLabel, `权限预设，${permissionLabel}，${permissionOptionLabel(draft.permission, permissionOptions)}`,
        <PermissionPresetIcon id={draft.permission} size={15} color={permissionHighRisk ? colors.danger : colors.text} />)}
      {showTeamControl && option("team", `Team ${draft.teamEnabled === undefined ? "默认" : draft.teamEnabled ? "开" : "关"}`, `Agent Team，${teamLabel}`,
        <PersonGroupIcon size={15} color={draft.teamEnabled ? colors.replyActionInk : colors.text} />)}
    </View>}
  </>;

  return <View style={{ flex: 1, backgroundColor: colors.bg, ...screenEdges(insets) }}>
    <TopBar divider={false} style={{ minHeight: 44, paddingVertical: 0 }}>
      <TopBarBackButton label="返回会话列表" onPress={close} disabled={busy} />
      <Text accessibilityRole="header" numberOfLines={1} style={text(fonts.header, { flex: 1, textAlign: "center", color: colors.text, weight: "600" })}>
        {allowed && foldTray ? `新建会话 · ${draft.attachments.length} 个附件` : "新建会话"}
      </Text>
      <ComposerIconButton label={keyboardOpen ? "收起键盘" : "展开键盘"} disabled={!allowed || (!keyboardOpen && editingDisabled)}
        onPress={() => keyboardOpen ? Keyboard.dismiss() : inputRef.current?.focus()}>
        {keyboardOpen ? <ChevronDownIcon size={16} color={colors.text} /> : <KeyboardIcon size={20} color={colors.text} />}
      </ComposerIconButton>
    </TopBar>
    {!allowed ? <View style={{ padding: metrics.space.xl }}><Hint>当前账号或电脑绑定已变化。重新连接原电脑后可查看草稿。</Hint></View> : <KeyboardViewport>
      <MessageColumn>
      <View style={{ flex: 1 }} onLayout={({ nativeEvent }) => setViewportHeight(nativeEvent.layout.height)}>
      <CodexComposer expanded inputRef={inputRef} value={draft.text} {...composerTrigger.input}
        suggestions={suggestions && headerLimit > 0 && <View style={{ maxHeight: headerLimit, overflow: "hidden" }}>{suggestions}</View>}
        maxLength={!connected || online.includes(CAP_ATTACHMENT) ? null : 4000}
        onChange={value => {
        if (editingDisabled) return;
        const allowPasteAttachment = !connected || online.includes(CAP_ATTACHMENT);
        const decision = evaluateComposerTextChange(latest.current.text, value, {
          limit: 4000,
          allowAttachment: allowPasteAttachment,
          remainingAttachments: DEFAULT_ATTACHMENT_LIMITS.maxCount - latest.current.attachments.length,
          maxAttachmentBytes: DEFAULT_ATTACHMENT_LIMITS.maxBytes,
        });
        if (decision.kind === "accept") {
          composerTrigger.onChange(decision.text);
          edit({ ...latest.current, text: decision.text });
          return;
        }
        if (decision.kind === "convert-to-attachment") {
          composerTrigger.onChange(decision.keepText);
          const remaining = DEFAULT_ATTACHMENT_LIMITS.maxCount - latest.current.attachments.length;
          const result = createTextAttachment(decision.attachmentText, {
            limits: DEFAULT_ATTACHMENT_LIMITS,
            maxCount: remaining,
          });
          if (result.attachments.length > 0) {
            edit({
              ...latest.current,
              text: decision.keepText,
              attachments: [...latest.current.attachments, ...result.attachments],
            });
          }
          setNotice(result.error ?? "超长粘贴已自动转为文本附件");
          return;
        }
        setNotice(decision.reason);
      }} placeholder="想让电脑帮你做什么？" inputLabel="首条消息" onSend={send} sendLabel={failed ? "重试并发送" : draft.sessionId ? "发送首条消息" : "创建并发送"}
        disabled={editingDisabled} canSend={sendEnabled} sending={sending} bottomInset={bottomInset}
        onAttachments={() => selectSheet("attachments")}
        modelControl={{ label: selectedModel?.label ?? draft.model?.model ?? "模型设置",
          effort: draft.model && (draft.model.reasoningEffort || selectedModel?.reasoningEfforts?.length) ? modelEffortLabel(draft.model.reasoningEffort) : undefined,
          onPress: () => { selectSheet("model"); if (!editingDisabled) loadModels(); } }}
        dock={!foldTray && draft.attachments.length > 0 && <NewSessionAttachments drafts={draft.attachments} uploads={uploads} size={tileSize}
          disabled={editingDisabled} onRemove={removeAttachment} onRetry={sendEnabled ? retryUpload : undefined} />}
        accessory={!suggestions && headerLimit > 0 && <ScrollView keyboardShouldPersistTaps="handled" style={{ flexGrow: 0, maxHeight: headerLimit }}
          contentContainerStyle={{ gap: metrics.space.xs }}>
          {(!keyboardOpen || headerLimit >= 200 || !(teamFailure || failed || draft.pending || storageNotice || notice)) && controls}
          {!draft.pending && !busy && (teamFailure || failed) && <View style={{ flexDirection: "row", alignItems: "flex-start", gap: metrics.space.sm,
            padding: metrics.space.md, borderRadius: metrics.radius.card, backgroundColor: colors.v2Sand }}>
            <AlertCircleIcon color={colors.v2Amber} size={18} />
            <View style={{ flex: 1, gap: metrics.space.xs }}>
              <Text accessibilityLiveRegion="polite" style={text(fonts.body, { color: colors.v2Amber, weight: "600" })}>
                {teamFailure ? "未能确认 Team 状态" : `第 ${failedIndex + 1} 个附件上传失败`}
              </Text>
              <Text style={text(fonts.small, { color: colors.v2Amber })}>
                {teamFailure ? "会话已创建。消息和附件未发送，草稿已保留。" : "首条消息未发送。可重试并发送，或移除此附件。"}
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.xs }}>
                {teamFailure ? <>
                  <ActionButton size="sm" label="重试检查" disabled={!canUseTeam} onPress={retryTeam} />
                  <ActionButton size="sm" label="改用电脑默认" onPress={() => setTeamPreset(undefined)} />
                </> : failed && <>
                  <ActionButton size="sm" label="重试并发送" disabled={!sendEnabled} onPress={send} />
                  <ActionButton size="sm" label="移除此附件" onPress={() => removeAttachment(failed.localId)} />
                </>}
              </View>
              {teamFailure?.detail && <Text style={muted}>{teamFailure.detail}</Text>}
            </View>
          </View>}
          {!connected && !sent && <Text accessibilityLiveRegion="polite" style={muted}>{sameHost ? "正在读取电脑能力…" : "电脑未连接 · 可继续编辑草稿"}</Text>}
          {connected && !sent && needsWorkspace && !selectedWorkspace && <Text accessibilityLiveRegion="polite" style={muted}>请先选择工作区，再创建会话。</Text>}
          {draft.skill && <Pill onPress={editingDisabled ? undefined : removeSkill} accessibilityLabel={`移除技能 ${draft.skill}`} style={{ alignSelf: "flex-start" }}>
            <Text numberOfLines={1} style={[muted, { flexShrink: 1 }]}>技能 · {draft.skill}</Text><CloseIcon color={colors.textSecondary} />
          </Pill>}
          {draft.pending && !busy && <View style={{ gap: metrics.space.xs }}>
            <Hint>上次操作结果待确认，草稿已保留。</Hint>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.xs }}>
              {state.mode === "shared" && <ActionButton label="核对上次操作" disabled={!connected} onPress={check} />}
              <ActionButton label="我已在电脑上核对" onPress={clearPending} />
            </View>
          </View>}
          {draft.attachments.length > 0 && connected && !online.includes(CAP_ATTACHMENT) && <Hint>这台电脑当前未开放附件。移除附件后可发送。</Hint>}
          {draft.preset !== undefined && connected && !canUsePreset && <Hint>这台电脑当前未开放所选 Agent 预设，可改回电脑默认预设。</Hint>}
          {draft.permission !== undefined && connected && !canUsePermission && <Hint>这台电脑当前未开放所选权限预设，可改回电脑默认权限。</Hint>}
          {draft.teamEnabled !== undefined && connected && !canUseTeam && <Hint>这台电脑当前未开放 Agent Team 设置（仅独占实例所有者且支持该能力的电脑可用），可改回默认后发送。</Hint>}
          {prompt.length > 4000 && <Hint>正文与技能名称合计最多 4000 字。</Hint>}
          {storageNotice && <Hint>{storageNotice}</Hint>}
          {!ready && storageNotice && <ActionButton label="重试读取草稿" onPress={loadDraft} />}
          {ready && !storageNotice && busy && <Hint>{uploading >= 0 ? `正在上传附件 ${uploading + 1} / ${draft.attachments.length}` :
            sending ? "正在准备并发送首条消息…" : teamFailure ? "正在核对 Team 状态…" : "正在处理…"}</Hint>}
          {notice && <Text accessibilityLiveRegion="polite" style={muted}>{notice}</Text>}
          {sent && <ActionButton label="返回会话列表" onPress={close} />}
        </ScrollView>} />
      </View>
      </MessageColumn>
    </KeyboardViewport>}
    {allowed && sheet === "attachments" && <CodexSheet visible title="添加附件" bottomInset={insets.bottom} onClose={closeSheet}>
      {connected && !online.includes(CAP_ATTACHMENT) ? <View style={{ paddingHorizontal: metrics.space.xl }}><Hint>这台电脑当前未开放附件。</Hint></View> : <>
        <SheetRow title="拍照" icon={<CameraIcon color={colors.text} />} onPress={() => add(pickFromCamera)} />
        <SheetRow title="从相册选择" icon={<GalleryIcon color={colors.text} />} onPress={() => add(pickFromLibrary)} />
        <SheetRow title="选择文件" icon={<FileIcon color={colors.text} />} onPress={() => add(pickFromFiles)} />
      </>}
    </CodexSheet>}
    {allowed && sheet === "model" && <>
      <SessionModelPicker visible onClose={closeSheet} bottomInset={insets.bottom} models={models.items?.models ?? []}
        {...(draft.model && { current: draft.model })} {...(models.loading && { loading: true })} {...(models.error && { error: models.error })}
        {...(!canUseModel && { unavailableReason: connected ? "这台电脑未开放模型选择。" : "连接电脑后可读取模型目录。" })}
        applyLabel="保存到草稿" applyNote="电脑会在首发前应用设置，并可能记为以后新会话的默认值。"
        {...(draft.model && { onReset: removeModel })} onRetry={loadModels}
        onApply={model => { edit({ ...latest.current, model }); setSheet(null); }} />
    </>}
    {allowed && sheet === "permission" && (
      <SessionPermissionPicker
        visible
        onClose={closeSheet}
        bottomInset={insets.bottom}
        permissions={permissionOptions}
        current={draft.permission}
        loading={models.loading ?? false}
        error={models.error}
        unavailableReason={!canUsePermission ? (connected ? "这台电脑未开放权限预设选择。" : "连接电脑后可读取权限预设。") : undefined}
        computerTitle={computerTitle || target.hostLabel}
        sessionTitle={currentWorkspaceLabel ? `新建会话（${currentWorkspaceLabel}）` : "新建会话"}
        applyNote="电脑会在首发或执行命令前应用所选权限预设。"
        onRetry={loadModels}
        onReset={draft.permission ? removePermission : undefined}
        onSelect={permission => { edit({ ...latest.current, permission }); setSheet(null); }}
      />
    )}
    {allowed && sheet === "preset" && (
      <SessionPresetPicker
        visible
        onClose={closeSheet}
        bottomInset={insets.bottom}
        presets={presetOptions}
        current={draft.preset}
        loading={models.loading ?? false}
        error={models.error}
        unavailableReason={!canUsePreset ? (connected ? "这台电脑未开放 Agent 预设选择。" : "连接电脑后可读取 Agent 预设。") : undefined}
        applyNote="仅可在未开始对话的新会话创建时指定 Agent 预设。"
        onRetry={loadModels}
        onReset={draft.preset ? removePreset : undefined}
        onSelect={preset => { edit({ ...latest.current, preset }); setSheet(null); }}
      />
    )}
    {allowed && sheet === "team" && <CodexSheet visible title="Agent Team" subtitle="首条消息发出前会先应用并回读宿主状态" bottomInset={insets.bottom} onClose={closeSheet}>
      {connected && !canUseTeam ? (
        <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.sm }}>
          <Hint>这台电脑当前未开放 Agent Team 设置（仅独占实例所有者且支持该能力的电脑可用）。</Hint>
          {draft.teamEnabled !== undefined && <ActionButton label="改回跟随电脑默认" onPress={() => setTeamPreset(undefined)} />}
        </View>
      ) : <>
        <SheetRow title="跟随电脑默认" note="沿用电脑当前的 Team 设置，不主动开启或关闭" selected={draft.teamEnabled === undefined} onPress={() => setTeamPreset(undefined)} />
        <SheetRow title="开启 Agent Team" note="使用共享任务板协作；若应用或回读失败，首条消息不会发送" selected={draft.teamEnabled === true} onPress={() => setTeamPreset(true)} />
        <SheetRow title="关闭 Agent Team" note="显式关闭团队模式；若应用或回读失败，首条消息不会发送" selected={draft.teamEnabled === false} onPress={() => setTeamPreset(false)} />
      </>}
    </CodexSheet>}
    {allowed && sheet === "catalog" && <SessionCommandPicker visible onClose={closeSheet} bottomInset={insets.bottom} initialCommand={initialCommand}
      {...(commands.items && { commands: commands.items })} {...(skills.items && { skills: skills.items })}
      {...(commands.loading && { commandsLoading: true })} {...(skills.loading && { skillsLoading: true })}
      {...(commands.error && { commandsError: commands.error })} {...(skills.error && { skillsError: skills.error })}
      {...((!canUseCommands || draft.sessionId === undefined) && { commandsUnavailableReason: !connected ? "连接电脑后可查看命令。" : canUseCommands ? "创建会话后可查看和执行宿主命令，当前草稿会保留。" : "此电脑未开放命令目录。" })}
      {...(!canUseSkills && { skillsUnavailableReason: !connected ? "连接电脑后可查看技能。" : "此电脑未开放技能目录。" })}
      {...((busy || draft.pending || !online.includes("command/execute")) && { commandExecutionUnavailableReason: "当前暂时无法执行命令。" })}
      {...((busy || draft.pending) && { skillInsertionUnavailableReason: "请等待当前操作完成。" })}
      {...(canCreate && !busy && !draft.pending && draft.sessionId === undefined && { prepareCatalog: {
        label: "创建会话并加载目录", onPress: prepare, commands: canUseCommands, skills: false,
      } })}
      executing={busy} {...(commandError && { executionError: commandError })} {...(notice && { notice })}
      onRetryCommands={() => loadCatalog("commands")} onRetrySkills={() => loadCatalog("skills")} onInsertSkill={insertSkill}
      onExecute={(command, args) => run(async () => {
        setCommandError(undefined);
        try {
          const result = await business.executeNewSessionCommand(target, latest.current, command.name, args, save);
          if (!mounted.current) return;
          if (result.kind === "error") { setCommandError({ name: command.name, message: result.text || "执行命令失败" }); return; }
          const opener = catalogTrigger.current;
          if (opener && latest.current.text === opener.value) edit({ ...latest.current, text: composerTrigger.replace(opener.at, "") });
          setSheet(null);
          setNotice(result.text || `已执行 /${command.name}`);
        } catch (error) {
          if (!mounted.current) return;
          if (latest.current.pending) setSheet(null);
          else setCommandError({ name: command.name, message: failureLabel(error, "未能执行命令") });
          throw error;
        }
      }, "未能确认命令结果，草稿已保留。")} />}
    {allowed && sheet === "workspace" && <CodexSheet visible title="选择工作区" subtitle="新会话将归入所选工作区" bottomInset={insets.bottom} onClose={closeSheet}>
      {workspaces === null
        ? <View style={{ paddingHorizontal: metrics.space.xl }}><Hint>正在读取工作区…</Hint></View>
        : workspaces.length === 0
          ? <View style={{ paddingHorizontal: metrics.space.xl }}><Hint>这台电脑还没有工作区。</Hint></View>
          : workspaces.map(row => <SheetRow key={row.workspaceId} title={row.title || row.workspaceId}
            selected={row.workspaceId === target.workspaceId} onPress={() => chooseWorkspace(row)} />)}
    </CodexSheet>}
    <ToastHost bottomOffset={insets.bottom + 116} />
  </View>;
}
