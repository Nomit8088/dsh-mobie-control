import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import ts from "typescript";
import {
  BOT_CAP_DISPATCH_CONFIG,
  BOT_CAP_DSH_DISPATCH,
  BOT_CAP_PRIVATE_APPROVAL,
  BOT_CAP_PRIVATE_RECORDS,
  BOT_CAP_THREADS,
  BOT_DISPATCH_DISCLOSURE,
  base64Encode,
} from "@dsh-mobile/protocol";
import { DISPATCH_CONFIG } from "../src/chat/private-chat-variant.ts";
import { dispatchFiles, dispatchTaskStatus, PrivateDispatchController } from "../src/store/private-dispatch.ts";
import { PrivateRequests } from "../src/store/private-requests.ts";
import { readDeliverableFile } from "../src/store/platform-business/files.ts";

const require = createRequire(import.meta.url);
let React, renderer;
try {
  const rendererPath = require.resolve("react-test-renderer");
  React = require(require.resolve("react", { paths: [rendererPath] }));
  renderer = require(rendererPath);
} catch {
  // Handled per-test with skip when react-test-renderer is unavailable.
}

const HOST_1 = "h_11111111111111111111111111111111";
const HOST_2 = "h_22222222222222222222222222222222";
const SCOPE = "a".repeat(64);
const LOGIN = "b".repeat(64);

function makeMemStore() {
  const data = new Map();
  return {
    async get(k) { return data.has(k) ? data.get(k) : null; },
    async set(k, v) { data.set(k, v); },
    async delete(k) { data.delete(k); },
  };
}

function loadComponent(relPath, extraModules = {}) {
  const src = readFileSync(new URL(relPath, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  const jsx = (type, props, key) => {
    const { children, ...rest } = props ?? {};
    const finalProps = key !== undefined ? { ...rest, key } : rest;
    if (Array.isArray(children)) return React.createElement(type, finalProps, ...children);
    return children !== undefined ? React.createElement(type, finalProps, children) : React.createElement(type, finalProps);
  };
  const rn = {
    View: props => React.createElement("View", props, props.children),
    Text: props => React.createElement("Text", props, props.children),
    useWindowDimensions: () => ({ width: 390, height: 844, scale: 2, fontScale: 1 }),
    ScrollView: React.forwardRef((props, _ref) => React.createElement("ScrollView", props, props.children)),
    Pressable: props => React.createElement("Pressable", props, props.children),
  };
  const modules = {
    react: React,
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: React.Fragment },
    "react-native": rn,
    "../../store/private-dispatch.ts": { dispatchFiles, dispatchTaskStatus },
    "../../theme/ThemeProvider.tsx": { useTheme: () => ({ reduceMotion: true }) },
    "./Motion.tsx": { BusyIndicator: "BusyIndicator" },
    "./tokens.ts": {
      useCodexColors: () => ({
        text: "#111", textSecondary: "#666", border: "#ddd", borderStrong: "#ccc", accent: "#06c", danger: "#c00", warn: "#c60",
        bgSheet: "#fff", bgRow: "#f4f5fa", bgElevated: "#f7f7f8", accentSoft: "#eef0ff", accentInk: "#fff",
        replyActionInk: "#4856be", v2Soft: "#f4f5fa", v2Tint: "#eef0ff", v2Sand: "#fff3de", v2Action: "#505ec6", v2ActionInk: "#fff", v2Green: "#127960", v2Amber: "#9a540b",
      }),
      useCodexFonts: () => ({ body: 15, small: 13, tiny: 11 }),
    },
    "./icons.tsx": {
      ArrowUpIcon: "ArrowUpIcon", ReceiptIcon: "ReceiptIcon", SuccessIcon: "SuccessIcon", PauseIcon: "PauseIcon",
      QuestionCircleIcon: "QuestionCircleIcon", ShieldIcon: "ShieldIcon",
      AlertCircleIcon: props => React.createElement("Icon", { name: "alert", ...props }),
      CheckIcon: props => React.createElement("Icon", { name: "check", ...props }),
      ChevronDownIcon: props => React.createElement("Icon", { name: "chevron-down", ...props }),
      ChevronRightIcon: props => React.createElement("Icon", { name: "chevron-right", ...props }),
      ClockIcon: props => React.createElement("Icon", { name: "clock", ...props }),
      FileIcon: props => React.createElement("Icon", { name: "file", ...props }),
      FolderIcon: props => React.createElement("Icon", { name: "folder", ...props }),
      LaptopIcon: props => React.createElement("Icon", { name: "laptop", ...props }),
      RefreshIcon: props => React.createElement("Icon", { name: "refresh", ...props }),
      SparkIcon: props => React.createElement("Icon", { name: "spark", ...props }),
      ThinkIcon: props => React.createElement("Icon", { name: "think", ...props }),
    },
    "./Primitives.tsx": {
      ActionButton: props => React.createElement("Button", { label: props.label, disabled: props.disabled, onPress: props.onPress }),
      Card: props => React.createElement("Card", props, props.children),
      Hint: props => React.createElement("Hint", props, props.children),
      text: (_s, extra) => extra,
    },
    "./Sheet.tsx": {
      CodexSheet: props => React.createElement("CodexSheet", { title: props.title, subtitle: props.subtitle, onClose: props.onClose }, props.children),
      SheetRow: props => React.createElement("SheetRow", { title: props.title, onPress: props.onPress }),
    },
    ...extraModules,
  };
  const fn = new Function("require", "exports", outputText);
  fn(id => {
    if (id in modules) return modules[id];
    throw new Error(`Unexpected module ${id}`);
  }, exports);
  return exports;
}

test("Round 3 Issue 5: readDeliverableFile reads real temp bytes by exact (seq, index), distinguishes same-name files, and enforces revocation", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cetus-r3-files-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fileA = join(dir, "a.md");
  const fileB = join(dir, "b.md");
  writeFileSync(fileA, "CONTENT_SEQ_11_INDEX_0\n");
  writeFileSync(fileB, "CONTENT_SEQ_12_INDEX_0_DIFFERENT\n");
  const catalog = new Map([
    ["11:0", { name: "report.md", path: fileA, version: "v11", kind: "text" }],
    ["12:0", { name: "report.md", path: fileB, version: "v12", kind: "text" }],
  ]);
  let authorized = true, changed = false;
  let state = { sessionId: "sess_1", caps: ["file"], fileBytes: null, preview: null };
  const active = {
    context: { mode: "exclusive" },
    isCurrent: () => authorized,
    retiredSessions: new Set(),
    rpc: {
      async request(method, args) {
        if (!authorized) throw new Error("permission/denied");
        const entry = catalog.get(`${args.target?.seq}:${args.target?.index}`);
        if (!entry) throw new Error("file/not-found");
        const buf = readFileSync(entry.path);
        if (method === "file/stat") {
          return { name: entry.name, kind: entry.kind, inWorkspace: true, bytes: buf.length, version: entry.version };
        }
        if (method === "file/read") {
          assert.equal(args.expectedVersion, entry.version);
          if (changed) return { version: "replaced" };
          const offset = args.offset ?? 0;
          const length = Math.min(args.length ?? buf.length, buf.length - offset);
          const slice = buf.subarray(offset, offset + length);
          return { name: entry.name, kind: entry.kind, bytes: buf.length, version: entry.version, offset, length: slice.length, eof: offset + slice.length === buf.length, data: base64Encode(slice) };
        }
        throw new Error(`unexpected ${method}`);
      },
    },
  };
  let currentFile = null;
  let resourceAbort = null;
  const host = {
    options: {},
    getActive: () => active,
    requireSessionRead: () => { if (!authorized) throw new Error("permission/denied"); return active; },
    selection: (act, sid) => ({
      request: { sessionId: sid, isCurrent: () => act.isCurrent() },
      check: () => { if (!act.isCurrent()) throw new Error("permission/denied"); },
    }),
    getState: () => state,
    publish: next => { state = next; },
    retireSession: () => {},
    setCurrentFile: c => { currentFile = c; },
    getCurrentFile: () => currentFile,
    setResourceAbort: c => { resourceAbort = c; },
    getResourceAbort: () => resourceAbort,
    closeFile: () => { state = { ...state, fileBytes: null, preview: null }; },
  };

  await readDeliverableFile(host, { seq: 11, index: 0 }, "preview");
  assert.equal(state.fileBytes.name, "report.md");
  assert.equal(Buffer.from(state.fileBytes.bytes).toString("utf8"), "CONTENT_SEQ_11_INDEX_0\n");

  await readDeliverableFile(host, { seq: 12, index: 0 }, "preview");
  assert.equal(state.fileBytes.name, "report.md");
  assert.equal(Buffer.from(state.fileBytes.bytes).toString("utf8"), "CONTENT_SEQ_12_INDEX_0_DIFFERENT\n");

  // A resolved declaration and a successful stat are still not proof the original version can be read.
  host.closeFile();
  changed = true;
  await assert.rejects(readDeliverableFile(host, { seq: 11, index: 0 }, "preview"), { code: "file/conflict" });
  assert.equal(state.fileBytes, null);
  authorized = false;
  await assert.rejects(readDeliverableFile(host, { seq: 11, index: 0 }, "preview"), /permission\/denied/);
});

test("Round 3 Issue 6: mounted DispatchSheet & TaskReceipt drive target reselect, page-2 models, invalid effort disable, calls pagination, and separate file/workbench actions", async t => {
  if (!React || !renderer || !DISPATCH_CONFIG) {
    t.skip("requires react-test-renderer and EXPO_PUBLIC_CETUS_DISPATCH_CONFIG=1");
    return;
  }
  const prevActEnv = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  t.after(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = prevActEnv; });
  const { DispatchSheet } = loadComponent("../src/ui/codex/DispatchSheet.tsx");
  const { TaskReceipt } = loadComponent("../src/ui/codex/TaskReceipt.tsx");
  // The sheet checks wall time too. Keep it on the same clock as the controller.
  t.mock.timers.enable({ apis: ["Date"], now: 5_000 });
  const requests = new PrivateRequests(makeMemStore());
  const openedFiles = [];
  const openedWb = [];
  const previewBase = {
    previewId: "pv_ui",
    originRef: "orig_ui",
    source: { threadId: "th_main_001", requestId: "r1", turnId: "t1", sourceMessageId: "user:t1", sourceKind: "user", sourceRevision: 1 },
    confirmId: "cfm_ui",
    target: { hostId: HOST_1, workspaceId: "ws_1", route: "ordinary", mode: "create" },
    hostName: "Mac Mini",
    workspaceName: "Cetus",
    instruction: "Full prompt\nLine 2",
    instructionDigest: "d".repeat(64),
    catalog: {
      catalogRevision: "cat_1",
      configRevision: "cfg_1",
      models: [{ provider: "openai", model: "m1", name: "Model 1", efforts: ["low", "high"], defaultEffort: "low", effortSupport: "selectable" }],
      selected: { provider: "openai", model: "m1", effortMode: "default", effectiveDefault: "low" },
      origin: "host_default",
      partial: false,
      busy: false,
      expiresAt: 100_000,
      nextCursor: "p_1",
    },
    pick: { provider: "openai", model: "m1" },
    choice: undefined,
    scope: "session",
    revision: 1,
    bindingDigest: "b".repeat(64),
    expiresAt: 100_000,
    ready: false,
    reasonCode: "effort_invalid",
  };
  const conn = {
    context: {
      nodeId: "bn_11111111111111111111111111111111", botId: "bot_1", accountId: "acc_QQQQQQQQQQQQQQQQQQQQQQ",
      registrationId: "reg_QQQQQQQQQQQQQQQQQQQQQQ", deviceId: "dev_1", leaseId: "l1", bindingId: "b1",
      threadId: "th_main_001", authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
      leaseExpiresAt: 9_000_000, policyExpiresAt: 9_000_000,
      threadsSummary: { activeThreadId: "th_main_001", totalCount: 1 },
      privateRecords: true, privateApproval: true, replyActions: true, dshDispatch: true, dispatchConfig: true,
      negotiatedCaps: [BOT_CAP_THREADS, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_DSH_DISPATCH, BOT_CAP_DISPATCH_CONFIG],
    },
    isOpen: () => true,
    async rpc(method, args) {
      if (method === "bot/dispatch/preview") return { preview: previewBase };
      if (method === "bot/dispatch/models") {
        assert.equal(args.cursor, "p_1");
        return { catalog: { ...previewBase.catalog, models: [{ provider: "anthropic", model: "m2", name: "Model 2", efforts: ["medium"], defaultEffort: "medium", effortSupport: "selectable" }], nextCursor: undefined } };
      }
      if (method === "bot/dispatch/options") {
        return { items: [{ kind: "host", optionId: HOST_2, label: "Linux 2", revision: 2, expiresAt: 100_000 }], revision: 2 };
      }
      if (method === "bot/dispatch/calls") {
        return {
          items: [{ step: 2, attempt: 1, headerSeq: 3, eventSeq: 4, eventKind: "assistant/message", choice: { provider: "openai", model: "m1", effortMode: "explicit", reasoningEffort: "low" } }],
          nextCursor: undefined,
        };
      }
      if (method === "bot/private/resolve") {
        if (args.kind === "file") return { kind: "file", hostId: HOST_1, sessionId: "s1", seq: 11, index: 0, name: "report.md" };
        return { kind: "workbench", hostId: HOST_1, hostName: "Mac Mini", sessionId: "s1", workspaceName: "Cetus" };
      }
      throw new Error(`unexpected ${method}`);
    },
  };
  const ctrl = new PrivateDispatchController({
    requests,
    getConnection: () => conn,
    getOwnerKeys: () => ({ scope: SCOPE, login: LOGIN }),
    getTopic: () => ({ threadId: "th_main_001" }),
    now: () => 5_000,
    onOpenFile: c => openedFiles.push(c),
    onOpenWorkbench: c => openedWb.push(c),
  });
  await ctrl.openFromActionResult({ originRef: "orig_ui", originRevision: 1, previewId: "pv_ui" });

  let tree;
  const renderSheet = () => {
    const el = React.createElement(DispatchSheet, { controller: ctrl, state: ctrl.getSnapshot().sheet, bottomInset: 0 });
    if (!tree) renderer.act(() => { tree = renderer.create(el); });
    else renderer.act(() => { tree.update(el); });
  };
  renderSheet();
  const findBtn = label => tree.root.findAllByType("Button").find(b => b.props.label === label);
  // Mandatory disclosure present & confirm disabled on invalid effort
  assert.ok(tree.root.findAllByType("Hint").some(h => h.props.children === BOT_DISPATCH_DISCLOSURE));
  assert.equal(tree.root.findByProps({ accessibilityLabel: "确认派发" }).props.disabled, true);
  // Click load more models -> Model 2 appears
  await renderer.act(async () => { findBtn("加载更多模型").props.onPress(); });
  renderSheet();
  assert.equal(ctrl.getSnapshot().sheet.preview.catalog.models.length, 2);
  // Click inline host selector -> Linux 2 appears inline without multi-step wizard reset
  const hostBtn = tree.root.findAllByType("Pressable").find(p => String(p.props.accessibilityLabel ?? "").startsWith("目标电脑"));
  assert.ok(hostBtn);
  await renderer.act(async () => { hostBtn.props.onPress(); });
  renderSheet();
  assert.ok(tree.root.findAllByType("Text").some(x => String(x.props.children) === "Linux 2"));
  renderer.act(() => { ctrl.closeFieldPicker(); });
  renderSheet();

  // Mount TaskReceipt -> paginate calls -> click file and workbench separately
  ctrl.ingestTasks([{
    dispatchId: "dp_1", attemptId: "att_1", sendRequestId: `bot_${"0".repeat(32)}`,
    source: previewBase.source, target: previewBase.target, revision: 1, title: "Task 1",
    runId: "run", boundSessionId: "s1", evidenceRef: "evidence",
    hostName: "Mac Mini", workspaceName: "Cetus", origin: "host_default", statusText: "ok",
    actualTruncated: true,
    requested: { provider: "openai", model: "m1", effortMode: "explicit", reasoningEffort: "low" },
    actual: [{ step: 1, attempt: 1, headerSeq: 1, eventSeq: 2, eventKind: "assistant/attempt", choice: { provider: "openai", model: "m1", effortMode: "explicit", reasoningEffort: "low" } }],
    verification: "matched", delivery: "accepted", result: "succeeded", freshness: "current", updatedAt: 5_000,
    files: [{ ref: "f_1", name: "report.md" }], canOpenWorkbench: true, workbenchRef: "wb_att_1",
  }]);
  ctrl.toggleTaskExpanded("att_1");
  let rTree;
  const renderReceipt = () => {
    const s = ctrl.getSnapshot();
    const el = React.createElement(TaskReceipt, {
      task: s.tasks.att_1, expanded: true, controller: ctrl,
      extraCalls: s.extraCalls.att_1, callsCursor: s.callsCursor.att_1, callsDone: s.callsDone.att_1, callsBusy: s.callsBusy.att_1, callsError: s.callsError.att_1,
    });
    if (!rTree) renderer.act(() => { rTree = renderer.create(el); });
    else renderer.act(() => { rTree.update(el); });
  };
  renderReceipt();
  const findRBtn = label => rTree.root.findAllByType("Button").find(b => b.props.label === label);
  const receiptAction = label => rTree.root.findAllByType("Pressable").find(p =>
    p.findAllByType("Text").some(x => x.props.children === label));
  await renderer.act(async () => { receiptAction("查看已核实调用记录（1）").props.onPress(); });
  await renderer.act(async () => { findRBtn("加载更多记录").props.onPress(); });
  renderReceipt();
  assert.ok(receiptAction("收起调用记录（2）"));
  assert.equal(ctrl.getSnapshot().extraCalls.att_1[0].eventSeq, 4);
  await renderer.act(async () => { findRBtn("查看 · report.md").props.onPress(); });
  assert.equal(openedWb.length, 0);
  await renderer.act(async () => { receiptAction("打开工作台").props.onPress(); });
  assert.equal(openedFiles.length, 1);
  assert.equal(openedFiles[0].seq, 11);
  assert.equal(openedWb.length, 1);
  assert.equal(openedWb[0].sessionId, "s1");
  renderer.act(() => { tree.unmount(); rTree.unmount(); });
});

test("Round 4 Issue 5: selecting page-2 model in mounted DispatchSheet keeps Model 2 visible and lets user adjust its effort immediately", async t => {
  if (!React || !renderer || !DISPATCH_CONFIG) {
    t.skip("requires react-test-renderer and EXPO_PUBLIC_CETUS_DISPATCH_CONFIG=1");
    return;
  }
  const prevActEnv = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  t.after(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = prevActEnv; });
  const { DispatchSheet } = loadComponent("../src/ui/codex/DispatchSheet.tsx");
  t.mock.timers.enable({ apis: ["Date"], now: 5_000 });
  const requests = new PrivateRequests(makeMemStore());
  const m1 = { provider: "openai", model: "m1", name: "Model 1", efforts: ["low"], defaultEffort: "low", effortSupport: "selectable" };
  const m2 = { provider: "anthropic", model: "m2", name: "Model 2", efforts: ["medium", "high"], defaultEffort: "medium", effortSupport: "selectable" };
  const basePreview = {
    previewId: "pv_r4_ui",
    originRef: "orig_r4_ui",
    source: { threadId: "th_main_001", requestId: "r1", turnId: "t1", sourceMessageId: "user:t1", sourceKind: "user", sourceRevision: 1 },
    confirmId: "cfm_r4_ui",
    target: { hostId: HOST_1, workspaceId: "ws_1", route: "ordinary", mode: "create" },
    hostName: "Mac Mini",
    workspaceName: "Cetus",
    instruction: "Check m2 effort",
    instructionDigest: "d".repeat(64),
    catalog: {
      catalogRevision: "cat_r4",
      configRevision: "cfg_r4",
      models: [m1],
      selected: { provider: "openai", model: "m1", effortMode: "default", effectiveDefault: "low" },
      origin: "host_default",
      partial: false,
      busy: false,
      expiresAt: 100_000,
      nextCursor: "p_1",
    },
    pick: { provider: "openai", model: "m1" },
    choice: { provider: "openai", model: "m1", effortMode: "default", effectiveDefault: "low" },
    scope: "session",
    revision: 1,
    bindingDigest: "b".repeat(64),
    expiresAt: 100_000,
    ready: true,
  };
  const conn = {
    context: {
      nodeId: "bn_11111111111111111111111111111111", botId: "bot_1", accountId: "acc_QQQQQQQQQQQQQQQQQQQQQQ",
      registrationId: "reg_QQQQQQQQQQQQQQQQQQQQQQ", deviceId: "dev_1", leaseId: "l1", bindingId: "b1",
      threadId: "th_main_001", authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
      leaseExpiresAt: 9_000_000, policyExpiresAt: 9_000_000,
      threadsSummary: { activeThreadId: "th_main_001", totalCount: 1 },
      privateRecords: true, privateApproval: true, replyActions: true, dshDispatch: true, dispatchConfig: true,
      negotiatedCaps: [BOT_CAP_THREADS, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_DSH_DISPATCH, BOT_CAP_DISPATCH_CONFIG],
    },
    isOpen: () => true,
    async rpc(method, args) {
      if (method === "bot/dispatch/preview") return { preview: basePreview };
      if (method === "bot/dispatch/models") return { catalog: { ...basePreview.catalog, models: [m2], nextCursor: undefined } };
      if (method === "bot/dispatch/revise") {
        // Server returns only page-1 catalog snapshot, matching production behavior.
        return {
          preview: {
            ...basePreview,
            revision: args.expectedRevision + 1,
            pick: { provider: args.pick.provider, model: args.pick.model },
            choice: args.pick.choice ?? { provider: args.pick.provider, model: args.pick.model, effortMode: "default", effectiveDefault: "medium" },
          },
        };
      }
      throw new Error(`unexpected ${method}`);
    },
  };
  const ctrl = new PrivateDispatchController({
    requests,
    getConnection: () => conn,
    getOwnerKeys: () => ({ scope: SCOPE, login: LOGIN }),
    getTopic: () => ({ threadId: "th_main_001" }),
    now: () => 5_000,
  });
  await ctrl.openFromActionResult({ originRef: "orig_r4_ui", originRevision: 1, previewId: "pv_r4_ui" });
  let tree;
  const renderSheet = () => {
    const el = React.createElement(DispatchSheet, { controller: ctrl, state: ctrl.getSnapshot().sheet, bottomInset: 0 });
    if (!tree) renderer.act(() => { tree = renderer.create(el); });
    else renderer.act(() => { tree.update(el); });
  };
  renderSheet();
  const findBtn = label => tree.root.findAllByType("Button").find(b => b.props.label === label);
  const modelPickerBtn = tree.root.findAllByType("Pressable").find(p => String(p.props.accessibilityLabel ?? "").startsWith("模型与思考"));
  assert.ok(modelPickerBtn);
  await renderer.act(async () => { modelPickerBtn.props.onPress(); });
  renderSheet();
  await renderer.act(async () => { findBtn("加载更多模型").props.onPress(); });
  renderSheet();
  const m2Pressable = tree.root.findAllByType("Pressable").find(p => {
    const txt = p.findAllByType("Text").map(x => (Array.isArray(x.props.children) ? x.props.children.join("") : String(x.props.children))).join("");
    return txt.includes("Model 2");
  });
  assert.ok(m2Pressable);
  await renderer.act(async () => { m2Pressable.props.onPress(); });
  renderSheet();
  // Model 2 stays visible AND its effort segmented option "高" (high) is clickable right away
  assert.ok(tree.root.findAllByType("Text").some(x => String(Array.isArray(x.props.children) ? x.props.children.join("") : x.props.children).includes("Model 2")));
  const highBtn = tree.root.findAllByType("Pressable").find(p => {
    const txt = p.findAllByType("Text").map(x => (Array.isArray(x.props.children) ? x.props.children.join("") : String(x.props.children))).join("");
    return txt === "高";
  });
  assert.ok(highBtn);
  await renderer.act(async () => { highBtn.props.onPress(); });
  renderSheet();
  assert.equal(ctrl.getSnapshot().sheet.preview.choice.model, "m2");
  assert.equal(ctrl.getSnapshot().sheet.preview.choice.reasoningEffort, "high");
  renderer.act(() => { tree.unmount(); });
});
