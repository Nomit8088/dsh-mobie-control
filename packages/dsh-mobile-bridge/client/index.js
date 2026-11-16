/**
 * Browser half of `@dsh-mobile/bridge`.
 *
 * Hand-authored in the exact shape `@deepseek-ai/dsh-client-modules` expects:
 * executing the file only registers a factory; the module body runs when the
 * Plugins page first materialises it. There is no bundler in this repository,
 * so this file is the built artifact as well as the source — keep it plain
 * ES2020 with no syntax the served browser would need transpiling.
 *
 * Contract notes (verified against DSH 0.2.1-rc.2 sources):
 *   - `require` resolves only the shell's frozen platform table (react,
 *     react/jsx-runtime, @deepseek-ai/cordis, dsh-client-ui-slots, ...). The
 *     settings/config-services are reached as *services* (`ctx.configForms`),
 *     never as modules.
 *   - `dsh-settings` derives a namespace per Loader entry from
 *     `entry.options.id`, so this page reads `configForms.get("mobile-bridge")`
 *     — the id `cordis.patch.yml` declares.
 *   - `plugins.bundle.config` is keyed by package name. The page owner does not
 *     pass a `form`, so the registration reads the form itself and registers
 *     only while the Host actually serves the namespace (`whileServed`).
 */
window.__ModuleLoader__.load({
  id: "@dsh-mobile/bridge",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    var React = require("react");
    var h = React.createElement;

    /** Loader entry id and settings namespace — one string, two roles. */
    var NS = "mobile-bridge";
    /** Bundle package name, the key `plugins.bundle.config` is registered under. */
    var BUNDLE = "@dsh-mobile/bridge";
    /**
     * The pairing page the Host registers on the DSH Web server. Relative to the
     * GUI origin, so it works behind a proxy prefix and needs no configured
     * public URL; `target="_blank"` keeps the settings panel from being replaced.
     */
    var PAIR_PATH = "/mobile-bridge/pair";

    var inject = ["slots", "locale", "configForms"];

    var zh = {
      summary: "Tailscale 虚拟内网配对桥：手机 App 连本机 DSH 的端口与默认 Workspace。",
      title: "DSH Mobile Tailscale 桥",
      intro: "手机 App 通过这里配置的端口直连本机 DSH。所有改动写入当前 profile，重启 DSH 后生效。",
      loading: "正在读取 Host 配置…",
      unavailable: "当前部署没有向浏览器开放该配置项。",
      readonly: "这份部署的配置是只读的，改动不会被保存。",
      save: "保存",
      saving: "保存中…",
      saved: "已保存",
      saveFailed: "Host 拒绝了这次修改，已保留你的草稿。",
      reset: "重置为默认",
      overridden: "已覆盖",
      restartHint: "改动只写入当前 profile；bridge 在启动时读取这些值，因此需要重启 DSH 才生效。",
      pairTitle: "扫码配对",
      pairHint: "手机 App 扫码即可连接本机。打开后二维码会显示在这里，也可以在同一页管理已配对设备。",
      pairOpen: "➜ 打开扫码配对页",
      pairUnavailable: "本机 Web 服务没有开放插件页面（headless 启动时如此）。改用下面的 loopback 管理地址。",
      adminHint: "loopback 管理地址（仅本机、需要 admin token）：",
      adminTokenHint: "token 在启动日志的「mobile-bridge admin (loopback only)」一行，或读文件：",
      copied: "已复制",
      copy: "复制",
      restarted: "需重启",
      invalid: "有字段格式不正确，先修正再保存。",
      "f:hostName": "电脑显示名称",
      "h:hostName": "手机上看到的电脑名；留空则使用「DSH Host」。",
      "f:port": "手机连接端口",
      "h:port": "TLS/WSS 监听端口，默认 3780。",
      "f:adminPort": "本机管理端口",
      "h:adminPort": "仅监听 127.0.0.1，默认 3781。",
      "f:maxMessages": "历史消息条数",
      "h:maxMessages": "一次订阅/翻页拉取的消息条数。",
      "f:outboundMaxBytes": "单帧字节上限",
      "h:outboundMaxBytes": "超过上限会断开连接让手机重新同步。",
      "f:defaultWorkspacePath": "默认 Workspace 目录",
      "h:defaultWorkspacePath": "手机新建会话默认加入的目录；留空则不分组。",
      "f:ensureDefaultWorkspace": "目录不存在时自动创建",
      "h:ensureDefaultWorkspace": "关闭时目录不存在会报错，而不是静默降级。",
    };

    var en = {
      summary: "Tailscale bridge: the port the phone app uses to reach this DSH, plus its default workspace.",
      title: "DSH Mobile Tailscale bridge",
      intro: "The phone app connects directly to this DSH over the port configured here. Changes are written to the active profile and apply after a DSH restart.",
      loading: "Reading the Host configuration…",
      unavailable: "This deployment does not expose that configuration to the browser.",
      readonly: "This deployment stores configuration read-only; changes will not be saved.",
      save: "Save",
      saving: "Saving…",
      saved: "Saved",
      saveFailed: "The Host rejected this change; your draft was kept.",
      reset: "Reset to default",
      overridden: "Overridden",
      restartHint: "Changes are written to the active profile only; the bridge reads them at start-up, so a DSH restart is required.",
      pairTitle: "Scan to pair",
      pairHint: "Pair the phone app by scanning the QR code. That page also lists and revokes paired devices.",
      pairOpen: "➜ Open the pairing page",
      pairUnavailable: "This host exposes no plugin pages (as in a headless run). Use the loopback admin address below instead.",
      adminHint: "Loopback admin address (this machine only, needs the admin token):",
      adminTokenHint: "The token is on the start-up line “mobile-bridge admin (loopback only)”, or in the file:",
      copied: "Copied",
      copy: "Copy",
      restarted: "needs restart",
      invalid: "Some fields are invalid; fix them before saving.",
      "f:hostName": "Computer display name",
      "h:hostName": "Shown on the phone. Empty falls back to “DSH Host”.",
      "f:port": "Phone-facing port",
      "h:port": "TLS/WSS listener port; default 3780.",
      "f:adminPort": "Admin port",
      "h:adminPort": "Loopback-only admin surface; default 3781.",
      "f:maxMessages": "History message window",
      "h:maxMessages": "Messages fetched per subscribe or page.",
      "f:outboundMaxBytes": "Outbound frame budget",
      "h:outboundMaxBytes": "Exceeding it closes the connection so the phone resyncs.",
      "f:defaultWorkspacePath": "Default workspace path",
      "h:defaultWorkspacePath": "New phone sessions join this workspace; empty leaves them ungrouped.",
      "f:ensureDefaultWorkspace": "Create that workspace when missing",
      "h:ensureDefaultWorkspace": "Off reports an error instead of silently degrading.",
    };

    /** Editable fields, in display order. `restarted` marks values read at start-up. */
    var FIELDS = [
      { key: "hostName", kind: "string", restarted: false },
      { key: "port", kind: "number", restarted: true },
      { key: "adminPort", kind: "number", restarted: true },
      { key: "maxMessages", kind: "number", restarted: false },
      { key: "outboundMaxBytes", kind: "number", restarted: false },
      { key: "defaultWorkspacePath", kind: "string", restarted: false },
      { key: "ensureDefaultWorkspace", kind: "boolean", restarted: false },
    ];

    var S = {
      card: { display: "flex", flexDirection: "column", gap: "14px", maxWidth: "760px" },
      heading: { margin: 0, fontSize: "16px", fontWeight: 600, color: "var(--dsw-alias-label-primary, inherit)" },
      intro: { margin: 0, fontSize: "13px", lineHeight: 1.6, color: "var(--dsw-alias-label-tertiary, #6b7280)" },
      row: { display: "flex", flexDirection: "column", gap: "6px" },
      labelLine: { display: "flex", alignItems: "baseline", gap: "8px", fontSize: "13px", fontWeight: 600, color: "var(--dsw-alias-label-primary, inherit)" },
      tag: { fontSize: "11px", fontWeight: 600, padding: "1px 6px", borderRadius: "6px", background: "var(--dsw-alias-bg-layer-3, #eef2f7)", color: "var(--dsw-alias-label-tertiary, #6b7280)" },
      hint: { margin: 0, fontSize: "12px", lineHeight: 1.5, color: "var(--dsw-alias-label-tertiary, #6b7280)" },
      // Every colour below is a real theme token: the shell redefines these per
      // light/dark theme, while a wrong name silently falls back and can leave
      // near-white text on a white field.
      input: { width: "100%", boxSizing: "border-box", padding: "7px 10px", fontSize: "13px", borderRadius: "8px", border: "0.5px solid var(--dsw-alias-border-l2, #cbd5e1)", background: "var(--dsw-alias-bg-layer-2, #fff)", color: "var(--dsw-alias-label-primary, inherit)", font: "inherit" },
      check: { display: "flex", alignItems: "center", gap: "8px", fontSize: "13px", color: "var(--dsw-alias-label-primary, inherit)" },
      actions: { display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" },
      button: { padding: "7px 16px", fontSize: "13px", fontWeight: 600, borderRadius: "8px", cursor: "pointer", border: "0.5px solid var(--dsw-alias-border-l2, #cbd5e1)", background: "var(--dsw-alias-bg-layer-2, #f1f5f9)", color: "var(--dsw-alias-label-primary, inherit)" },
      primary: { background: "var(--dsw-alias-button-primary-fill, #2563eb)", borderColor: "transparent", color: "var(--dsw-alias-label-primary-inverted, #fff)" },
      status: { fontSize: "12px", color: "var(--dsw-alias-label-tertiary, #6b7280)" },
      error: { fontSize: "12px", color: "var(--dsw-alias-state-error-primary, #dc2626)" },
      mono: { fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: "12px", color: "var(--dsw-alias-label-secondary, inherit)" },
      divider: { height: "0.5px", background: "var(--dsw-alias-border-l2, #e2e8f0)", margin: "2px 0" },
      pairBox: { display: "flex", flexDirection: "column", gap: "8px", padding: "14px 16px", borderRadius: "12px", background: "var(--dsw-alias-bg-layer-3, #eef2f7)" },
      link: { display: "inline-flex", alignItems: "center", gap: "6px", alignSelf: "flex-start", padding: "8px 16px", fontSize: "13px", fontWeight: 600, borderRadius: "8px", textDecoration: "none", background: "var(--dsw-alias-button-primary-fill, #2563eb)", color: "var(--dsw-alias-label-primary-inverted, #fff)" },
    };

    /** Numbers arrive from `<input>` as strings; an absent draft means "cleared". */
    function toDraft(value) {
      if (value === undefined || value === null) return "";
      return String(value);
    }

    /** A blank draft (undefined, null, or "") clears the field. */
    function isBlank(value) {
      return value === undefined || value === null || value === "";
    }

    function parseField(field, draft) {
      if (field.kind === "boolean") {
        // A missing draft means "never touched", not "false": writing false for
        // an untouched switch would override the composition default.
        return { ok: true, value: isBlank(draft) ? undefined : Boolean(draft) };
      }
      if (field.kind === "number") {
        if (isBlank(draft)) return { ok: true, value: undefined };
        var n = Number(draft);
        return Number.isInteger(n) ? { ok: true, value: n } : { ok: false };
      }
      return { ok: true, value: isBlank(draft) ? undefined : draft };
    }

    /**
     * Build the ordered mutation list. A field whose draft equals the current
     * Host value is left alone; a cleared field becomes `unset` so it re-inherits
     * the composition default instead of writing an empty string.
     */
    function diff(fields, value, draft) {
      var ops = [];
      var invalid = false;
      for (var i = 0; i < fields.length; i++) {
        var field = fields[i];
        var current = value === undefined ? undefined : value[field.key];
        var next = parseField(field, draft[field.key]);
        if (!next.ok) {
          invalid = true;
          continue;
        }
        var a = toDraft(current);
        var b = toDraft(next.value);
        if (a === b) continue;
        ops.push(next.value === undefined ? { op: "unset", path: [field.key] } : { op: "set", path: [field.key], value: next.value });
      }
      return { ops: ops, invalid: invalid };
    }

    exports.NS = NS;
    exports.inject = inject;
    /**
     * Test seam: the pure draft→mutation helpers. They are the one piece of this
     * file whose correctness a mount-less test can prove, and a wrong `undefined`
     * check here silently turns every save into "invalid fields".
     */
    exports.__test = { FIELDS: FIELDS, parseField: parseField, diff: diff, toDraft: toDraft };

    exports.apply = function apply(ctx) {
      var t = ctx.locale.bind(NS);
      ctx.effect(function () {
        return ctx.locale.register(NS, { zh: zh, en: en });
      }, "dsh-mobile-bridge: dictionaries");

      /** One page for the whole bundle; the form comes from the Host namespace. */
      function BridgeConfigPage(props) {
        var view = props.view;
        var form = ctx.configForms.get(NS);
        var snapshot = React.useSyncExternalStore(
          React.useCallback(function (notify) { return form.subscribe(notify); }, []),
          React.useCallback(function () { return form.getSnapshot(); }, []),
        );
        var state = React.useState({ draft: {}, touched: false, busy: false, message: "", failed: false });
        var ui = state[0];
        var setUi = state[1];

        // Seed the draft from the first accepted Host section, then leave the
        // user's edits alone across later refreshes.
        React.useEffect(function () {
          if (ui.touched || snapshot.status !== "ready" || snapshot.value === undefined) return;
          var next = {};
          for (var i = 0; i < FIELDS.length; i++) next[FIELDS[i].key] = snapshot.value[FIELDS[i].key];
          setUi(function (previous) { return previous.touched ? previous : { draft: next, touched: false, busy: previous.busy, message: previous.message, failed: previous.failed }; });
        }, [snapshot.status, snapshot.revision, ui.touched]);

        if (view === "summary") return t("summary");

        function setField(key, raw) {
          setUi(function (previous) {
            var draft = Object.assign({}, previous.draft);
            draft[key] = raw;
            return { draft: draft, touched: true, busy: previous.busy, message: previous.message, failed: previous.failed };
          });
        }

        function save() {
          var result = diff(FIELDS, snapshot.value, ui.draft);
          if (result.invalid) {
            setUi(function (p) { return Object.assign({}, p, { message: t("invalid"), failed: true }); });
            return;
          }
          if (result.ops.length === 0) {
            setUi(function (p) { return Object.assign({}, p, { message: t("saved"), failed: false, touched: false }); });
            return;
          }
          setUi(function (p) { return Object.assign({}, p, { busy: true, message: t("saving"), failed: false }); });
          form.mutate(result.ops, snapshot.revision).then(function (accepted) {
            setUi(function (p) {
              return { draft: p.draft, touched: accepted ? false : p.touched, busy: false, message: t(accepted ? "saved" : "saveFailed"), failed: !accepted };
            });
          }, function (error) {
            setUi(function (p) { return Object.assign({}, p, { busy: false, message: String(error && error.message ? error.message : error), failed: true }); });
          });
        }

        function reset(field) {
          form.unset(field.key).then(function () {
            setUi(function (p) {
              var draft = Object.assign({}, p.draft);
              draft[field.key] = "";
              return { draft: draft, touched: true, busy: p.busy, message: p.message, failed: p.failed };
            });
          });
        }

        if (snapshot.status === "loading") {
          return h("div", { style: S.card }, h("p", { style: S.intro }, t("loading")));
        }
        if (snapshot.status === "unavailable") {
          return h("div", { style: S.card }, h("p", { style: S.intro }, t("unavailable")));
        }

        var value = snapshot.value || {};
        var editable = snapshot.writable !== false;
        // The loopback admin port is a *start-up* value, so the displayed hint
        // follows the saved config, not the user's unsaved draft.
        var adminBase = "http://127.0.0.1:" + String(value.adminPort === undefined ? 3781 : value.adminPort);
        var rows = FIELDS.map(function (field) {
          var overridden = snapshot.user !== undefined && snapshot.user !== null && Object.prototype.hasOwnProperty.call(snapshot.user, field.key);
          var field_hint = t("h:" + field.key);
          var line = h("div", { style: S.labelLine },
            h("span", null, t("f:" + field.key)),
            overridden ? h("span", { style: S.tag }, t("overridden")) : null,
          );
          var control;
          if (field.kind === "boolean") {
            control = h("label", { style: S.check },
              h("input", { type: "checkbox", checked: Boolean(ui.draft[field.key]), disabled: !editable, onChange: function (event) { setField(field.key, event.target.checked); } }),
              h("span", null, field_hint),
            );
            return h("div", { style: S.row, key: field.key }, line, control);
          }
          control = h("input", {
            style: S.input,
            type: field.kind === "number" ? "number" : "text",
            value: toDraft(ui.draft[field.key]),
            disabled: !editable,
            placeholder: toDraft(value[field.key]),
            onChange: function (event) { setField(field.key, event.target.value); },
          });
          return h("div", { style: S.row, key: field.key },
            line,
            control,
            h("p", { style: S.hint }, field_hint),
            overridden && editable ? h("button", { type: "button", style: Object.assign({}, S.button, { alignSelf: "flex-start", padding: "3px 10px", fontSize: "12px" }), onClick: function () { reset(field); } }, t("reset")) : null,
          );
        });

        return h("div", { style: S.card },
          // The pairing entry comes FIRST: it is the reason the plugin exists and
          // the one thing a user could not discover before. It is a real link to
          // the Host-served page (/mobile-bridge/pair), authenticated by the DSH
          // browser session, so it never carries a credential of its own.
          h("div", { style: S.pairBox },
            h("h3", { style: S.heading }, t("pairTitle")),
            h("p", { style: S.hint }, t("pairHint")),
            h("a", { style: S.link, href: PAIR_PATH, target: "_blank", rel: "noreferrer" }, t("pairOpen")),
          ),
          h("div", { style: S.divider }),
          h("h3", { style: S.heading }, t("title")),
          h("p", { style: S.intro }, t("intro")),
          rows,
          h("div", { style: S.divider }),
          h("p", { style: S.hint }, t("restartHint")),
          h("p", { style: S.hint }, t("adminHint"), " ", h("span", { style: S.mono }, adminBase + "/admin/bindings?format=html&token=…")),
          h("p", { style: S.hint }, t("adminTokenHint"), " ", h("span", { style: S.mono }, "$DSH_HOME/mobile-bridge/admin.token")),
          editable ? null : h("p", { style: S.hint }, t("readonly")),
          h("div", { style: S.actions },
            h("button", { type: "button", style: Object.assign({}, S.button, S.primary), disabled: !editable || ui.busy, onClick: save }, ui.busy ? t("saving") : t("save")),
            h("span", { style: ui.failed ? S.error : S.status }, ui.message),
          ),
        );
      }

      ctx.effect(function () {
        return ctx.configForms.whileServed([NS], function () {
          return ctx.slots.inject("plugins.bundle.config", function () {
            return ctx.slots.register({ name: "plugins.bundle.config", key: BUNDLE, locale: NS }, BridgeConfigPage);
          });
        });
      }, "dsh-mobile-bridge: web configuration page");
    };

    return module.exports;
  },
});
