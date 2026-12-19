import { createHash } from 'node:crypto';

// Only these static bytes are authorized by the console's style-src policy.
export const CONSOLE_STYLE = `
:root {
  color-scheme: light dark;
  --font-sans: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'PingFang SC', 'Segoe UI', 'Microsoft YaHei', system-ui, sans-serif;
  --font-mono: ui-monospace, 'SFMono-Regular', Menlo, Monaco, Consolas, monospace;
  --canvas: #f7f7f8;
  --sidebar-bg: #ffffff;
  --surface: #ffffff;
  --subtle: #f4f4f5;
  --hover: #efeff1;
  --header-bg: rgba(255, 255, 255, 0.9);
  --code-bg: #f1f2f4;
  --line: #e4e4e7;
  --line-strong: #d4d4d8;
  --hairline: #efeff1;
  --ink: #0d0d0d;
  --secondary: #52525b;
  --muted: #71717a;
  --accent: #0b6e72;
  --accent-dark: #09565a;
  --accent-text: #0b6e72;
  --accent-ink: #ffffff;
  --tint: #e6f4f3;
  --tint-line: #b2ddd9;
  --ok: #15803d;
  --ok-bg: #dcfce7;
  --warn: #92400e;
  --warn-bg: #fef3c7;
  --warn-line: #fde68a;
  --danger: #b91c1c;
  --danger-dark: #991b1b;
  --danger-bg: #fee2e2;
  --danger-line: #fecaca;
  --owner: #6d28d9;
  --owner-bg: #f3e8ff;
  --canvas-dot: #d4d4d8;
  --canvas-graph: #fafafb;
  --radius: 12px;
  --radius-md: 8px;
  --radius-sm: 6px;
  --sidebar: 236px;
  --shadow-xs: 0 1px 2px rgba(0, 0, 0, 0.04);
  --shadow-sm: 0 2px 8px rgba(0, 0, 0, 0.06);
  --shadow-lg: 0 12px 32px rgba(0, 0, 0, 0.14);
  font: 14.5px/1.55 var(--font-sans);
  color: var(--ink);
  background: var(--canvas);
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --canvas: #09090b;
    --sidebar-bg: #111113;
    --surface: #141416;
    --subtle: #1c1c1f;
    --hover: #232328;
    --header-bg: rgba(17, 17, 19, 0.9);
    --code-bg: #1e1e22;
    --line: #27272a;
    --line-strong: #3f3f46;
    --hairline: #1e1e22;
    --ink: #fafafa;
    --secondary: #a1a1aa;
    --muted: #81818b;
    --accent: #0d9488;
    --accent-dark: #14b8a6;
    --accent-text: #2dd4bf;
    --accent-ink: #ffffff;
    --tint: #0f2928;
    --tint-line: #134e4a;
    --ok: #4ade80;
    --ok-bg: #052e16;
    --warn: #fbbf24;
    --warn-bg: #2e2105;
    --warn-line: #78350f;
    --danger: #f87171;
    --danger-dark: #ef4444;
    --danger-bg: #2b0b0b;
    --danger-line: #7f1d1d;
    --owner: #c4b5fd;
    --owner-bg: #2e1065;
    --canvas-dot: #27272a;
    --canvas-graph: #0c0c0e;
    --shadow-xs: 0 1px 2px rgba(0, 0, 0, 0.35);
    --shadow-sm: 0 4px 12px rgba(0, 0, 0, 0.4);
    --shadow-lg: 0 16px 40px rgba(0, 0, 0, 0.65);
  }
}
:root[data-theme="dark"] {
  color-scheme: dark;
  --canvas: #09090b;
  --sidebar-bg: #111113;
  --surface: #141416;
  --subtle: #1c1c1f;
  --hover: #232328;
  --header-bg: rgba(17, 17, 19, 0.9);
  --code-bg: #1e1e22;
  --line: #27272a;
  --line-strong: #3f3f46;
  --hairline: #1e1e22;
  --ink: #fafafa;
  --secondary: #a1a1aa;
  --muted: #81818b;
  --accent: #0d9488;
  --accent-dark: #14b8a6;
  --accent-text: #2dd4bf;
  --accent-ink: #ffffff;
  --tint: #0f2928;
  --tint-line: #134e4a;
  --ok: #4ade80;
  --ok-bg: #052e16;
  --warn: #fbbf24;
  --warn-bg: #2e2105;
  --warn-line: #78350f;
  --danger: #f87171;
  --danger-dark: #ef4444;
  --danger-bg: #2b0b0b;
  --danger-line: #7f1d1d;
  --owner: #c4b5fd;
  --owner-bg: #2e1065;
  --canvas-dot: #27272a;
  --canvas-graph: #0c0c0e;
  --shadow-xs: 0 1px 2px rgba(0, 0, 0, 0.35);
  --shadow-sm: 0 4px 12px rgba(0, 0, 0, 0.4);
  --shadow-lg: 0 16px 40px rgba(0, 0, 0, 0.65);
}
:root[data-theme="light"] { color-scheme: light; }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body { margin: 0; -webkit-font-smoothing: antialiased; }
img { display: block; max-width: 100%; }
a { color: var(--accent-text); text-decoration: none; text-underline-offset: 3px; }
a:hover { text-decoration: underline; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.skip { position: fixed; top: .5rem; left: 1rem; z-index: 40; background: var(--surface); color: var(--ink); border: 1px solid var(--line); border-radius: var(--radius-sm); padding: .6rem .9rem; clip-path: inset(50%); }
.skip:focus { clip-path: none; }
.icon { flex: none; vertical-align: middle; width: 18px; height: 18px; }

/* Sidebar & Navigation */
.sidebar { position: fixed; inset: 0 auto 0 0; width: var(--sidebar); overflow-y: auto; display: flex; flex-direction: column; padding: 16px 12px; background: var(--sidebar-bg); border-right: 1px solid var(--line); color: var(--ink); z-index: 10; }
.brand, .person, .side a { display: flex; align-items: center; gap: 10px; color: inherit; text-decoration: none; }
.brand:hover, .person:hover, .side a:hover { text-decoration: none; }
.brand { width: max-content; padding: 4px 8px 12px; font-size: 17px; line-height: 1.1; letter-spacing: -.02em; font-weight: 700; }
.brand small { display: block; margin-top: 2px; font-size: 10px; letter-spacing: .14em; color: var(--muted); font-weight: 600; }
.mark { width: 34px; height: 34px; flex: none; object-fit: contain; border-radius: 10px; background: var(--tint); border: 1px solid var(--tint-line); }
.side { margin-top: 8px; display: flex; flex-direction: column; gap: 14px; }
.nav-group { display: flex; flex-direction: column; gap: 2px; }
.nav-group-title { padding: 0 10px 4px; font-size: 11px; font-weight: 600; color: var(--muted); letter-spacing: .04em; }
.side a { min-height: 38px; padding: 7px 10px; border: 1px solid transparent; border-radius: var(--radius-md); color: var(--secondary); font-size: 13.5px; font-weight: 500; white-space: nowrap; }
.side a:hover { background: var(--subtle); color: var(--ink); }
.side a:is([aria-current], .selected) { background: var(--tint); border-color: var(--tint-line); color: var(--accent-text); font-weight: 600; }
.side .icon { color: currentColor; opacity: .85; }
.person { margin-top: auto; padding: 10px 8px 4px; border-top: 1px solid var(--hairline); }
.person-link { display: flex; align-items: center; gap: 10px; padding: 7px 8px; border-radius: var(--radius-md); color: var(--ink); text-decoration: none; width: 100%; }
.person-link:hover { background: var(--subtle); text-decoration: none; }
.person-name { flex: 1; min-width: 0; font-size: 13px; font-weight: 600; overflow-wrap: anywhere; }
.person-name small { display: block; color: var(--muted); font-size: 11.5px; font-weight: 400; }
.avatar { display: grid; place-items: center; flex: none; width: 32px; height: 32px; border-radius: 9px; background: var(--tint); border: 1px solid var(--tint-line); color: var(--accent-text); font-weight: 700; font-size: 13px; }

/* Shell & Topbar */
.shell { margin-left: var(--sidebar); min-height: 100vh; display: flex; flex-direction: column; }
.top { position: sticky; top: 0; z-index: 20; display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 52px; padding: 8px clamp(16px, 3vw, 36px); border-bottom: 1px solid var(--line); background: var(--header-bg); backdrop-filter: blur(10px); color: var(--muted); font-size: 13px; }
.top-left { display: flex; align-items: center; gap: 10px; min-width: 0; }
.top-right { display: flex; align-items: center; gap: 6px; flex: none; }
.top nav { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; min-width: 0; }
.top a { color: var(--muted); text-decoration: none; }
.top a:hover { color: var(--ink); text-decoration: underline; }
.top [aria-current] { font-weight: 600; color: var(--ink); }
.mobile-nav-btn { display: none; align-items: center; justify-content: center; width: 44px; height: 44px; padding: 0; border-radius: var(--radius-md); border: 1px solid var(--line); background: var(--surface); color: var(--ink); }
.nav-drawer { position: fixed; inset: 0 auto 0 0; margin: 0; width: min(290px, 84vw); height: 100%; max-height: 100%; border: 0; border-right: 1px solid var(--line); padding: 16px 12px; background: var(--sidebar-bg); color: var(--ink); box-shadow: var(--shadow-lg); overflow-y: auto; }
.nav-drawer::backdrop { background: rgba(0, 0, 0, 0.45); backdrop-filter: blur(2px); }
.nav-drawer-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding-bottom: 10px; border-bottom: 1px solid var(--hairline); }
.nav-drawer .brand { padding: 2px 4px; }

/* Main & Headings */
main { width: 100%; max-width: 1380px; margin: 0 auto; min-width: 0; padding: 24px clamp(16px, 3vw, 36px) 52px; overflow-wrap: anywhere; }
.page-heading { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px 16px; margin-bottom: 20px; }
.actions, .status-group { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
h1, h2, h3, h4 { line-height: 1.28; }
h1 { margin: 0; font-size: clamp(22px, 2.2vw, 26px); font-weight: 680; letter-spacing: -.025em; }
h2 { margin: 0 0 14px; font-size: 16px; font-weight: 650; letter-spacing: -.01em; }
h3 { margin: 0 0 10px; font-size: 14.5px; font-weight: 650; }
h4 { margin: 14px 0 8px; font-size: 13.5px; font-weight: 650; }
p { margin-block: 8px; }
section, .panel, main > .scroll { margin-block: 16px; }
main section, .panel, main > dl { border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); padding: clamp(16px, 2vw, 20px); box-shadow: var(--shadow-xs); }
main > form { margin-block: 14px; }
main > form.form-card { border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); padding: clamp(16px, 2vw, 20px); box-shadow: var(--shadow-xs); }
main section > :last-child, .panel > :last-child { margin-bottom: 0; }
small, .muted, dt { color: var(--muted); }

/* Tabs */
.tabs { display: inline-flex; flex-wrap: wrap; gap: 3px; margin: 0 0 18px; padding: 3px; background: var(--subtle); border: 1px solid var(--line); border-radius: 10px; }
.tabs a { padding: 6px 12px; min-height: 34px; display: inline-flex; align-items: center; gap: 6px; border-radius: 7px; border: 1px solid transparent; color: var(--secondary); font-size: 13px; font-weight: 500; text-decoration: none; }
.tabs a:hover { color: var(--ink); text-decoration: none; }
.tabs [aria-current] { background: var(--surface); color: var(--ink); border-color: var(--line); font-weight: 600; box-shadow: var(--shadow-xs); }

/* Tables */
.table-card, .scroll { border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); box-shadow: var(--shadow-xs); margin-block: 16px; overflow: hidden; }
.table-heading { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px 16px; padding: 13px 16px; }
.table-heading h3 { margin: 0; }
.table-tools { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; }
.table-tools label { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; font-size: 12.5px; color: var(--muted); }
.table-tools [role=status] { color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.search-field { display: flex; align-items: center; position: relative; }
.search-field .icon { position: absolute; inset-inline-start: 10px; width: 15px; height: 15px; color: var(--muted); pointer-events: none; }
.search-field input[type=search] { width: min(15rem, 100%); margin: 0; min-height: 34px; padding-inline-start: 32px; font-size: 13px; }
.frame, .scroll { overflow: auto; max-height: 68vh; }
.frame { border-block-start: 1px solid var(--line); background: linear-gradient(to right, var(--surface) 30%, transparent), linear-gradient(to right, transparent, var(--surface) 70%) 100% 0, radial-gradient(farthest-side at 0 50%, rgba(0, 0, 0, .09), transparent), radial-gradient(farthest-side at 100% 50%, rgba(0, 0, 0, .09), transparent) 100% 0; background-repeat: no-repeat; background-size: 32px 100%, 32px 100%, 10px 100%, 10px 100%; background-attachment: local, local, scroll, scroll; }
table { width: 100%; border-spacing: 0; font-size: 13.5px; }
caption { text-align: start; font-weight: 650; padding: 12px 14px; }
th, td { text-align: start; vertical-align: middle; padding: 11px 14px; border-bottom: 1px solid var(--hairline); }
th { font-weight: 600; font-size: 12px; color: var(--muted); white-space: nowrap; }
thead { position: sticky; top: 0; background: var(--subtle); z-index: 1; }
tbody tr:hover { background: var(--hover); }
tr:last-child td { border: 0; }
td small { display: block; margin-top: 2px; }
td:first-child { min-width: 9rem; }
.frame td { overflow-wrap: normal; }
.frame td time { white-space: nowrap; }
.entity { font-weight: 600; color: var(--ink); text-decoration: none; overflow-wrap: anywhere; }
.entity:hover { color: var(--accent-text); text-decoration: underline; }
.identifier { display: block; color: var(--muted); font-size: 12px; }
.operation-meta { display: block; margin-block-start: 3px; color: var(--muted); font-size: 12px; }
.empty { padding: 16px 18px; border: 1px dashed var(--line-strong); border-radius: var(--radius-md); background: var(--subtle); color: var(--muted); }
.empty strong { color: var(--ink); }
.empty p { margin: 4px 0 0; font-size: 13px; }
.filter-empty { margin: 12px; }

/* Lists & Audit */
main ul { list-style: none; padding: 0; margin: 0; }
main li { padding: 10px 0; border-bottom: 1px solid var(--hairline); }
main li:last-child { border-bottom: 0; }
.audit-list li { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; font-size: 13px; }
dl { display: grid; grid-template-columns: minmax(7rem, 11rem) minmax(0, 1fr); gap: 8px 14px; margin-block: 10px; font-size: 13.5px; }
dd { margin: 0; white-space: pre-wrap; min-width: 0; }
code { font: 12.5px/1.45 var(--font-mono); background: var(--code-bg); padding: 1px 5px; border-radius: 5px; overflow-wrap: anywhere; }
time { font-variant-numeric: tabular-nums; }

/* Copyable Secret / Code */
.secret-box { border-color: var(--tint-line); background: var(--tint); }
.secret-code-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 10px 0; padding: 10px 12px; background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius-md); }
.secret-code-row code { flex: 1; background: transparent; padding: 0; font-size: 14px; font-weight: 600; letter-spacing: .02em; }
.copy-btn { min-height: 32px; padding: 4px 10px; font-size: 12.5px; }

/* Forms & Buttons */
label, form small { display: block; }
form p { margin-block: 10px; }
form label { font-weight: 600; font-size: 13px; }
button, input, select, textarea, .button { font: inherit; color: var(--ink); border: 1px solid var(--line-strong); border-radius: var(--radius-md); background: var(--surface); padding: 7px 12px; max-width: 100%; }
input:not([type=hidden], [type=checkbox], [type=radio]), select, textarea { display: block; margin-block: 5px 8px; min-height: 38px; }
input:not([type=hidden], [type=checkbox], [type=radio]), textarea { width: min(100%, 28rem); }
input:focus, select:focus, textarea:focus { border-color: var(--accent); outline: 2px solid var(--tint); outline-offset: 0; }
button, .button { min-height: 36px; font-weight: 550; font-size: 13.5px; transition: background .12s, border-color .12s; }
button, summary { cursor: pointer; }
button:hover, .button:hover { background: var(--subtle); color: var(--ink); text-decoration: none; }
button:disabled { opacity: .6; cursor: wait; }
.button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; text-decoration: none; white-space: nowrap; }
.button .icon, button .icon { width: 15px; height: 15px; }
.button-quiet { border-color: transparent; background: transparent; color: var(--secondary); }
.button-quiet:hover { background: var(--subtle); color: var(--ink); }
.button-primary, .auth form button, .name-editor button { color: var(--accent-ink); background: var(--accent); border-color: var(--accent); }
.button-primary:hover, .auth form button:hover, .name-editor button:hover { color: var(--accent-ink); background: var(--accent-dark); border-color: var(--accent-dark); }
.button-danger { color: var(--danger); background: var(--surface); border-color: var(--danger-line); }
.button-danger:hover { color: var(--danger); background: var(--danger-bg); border-color: var(--danger); }
.button-danger-solid { color: #ffffff; background: var(--danger); border-color: var(--danger); }
.button-danger-solid:hover { color: #ffffff; background: var(--danger-dark); border-color: var(--danger-dark); }
.inline-form { display: inline-flex; align-items: center; margin: 0; }
form { margin-block: 10px; }

/* Notices & Alerts */
.error, [role=alert] { padding: 11px 14px; background: var(--danger-bg); color: var(--danger); border: 1px solid var(--danger-line); border-radius: var(--radius-md); font-size: 13.5px; }
.notice { padding: 11px 14px; border: 1px solid var(--tint-line); border-radius: var(--radius-md); background: var(--tint); color: var(--ink); font-size: 13.5px; }
.name-editor:target, .panel:target { border-color: var(--accent); box-shadow: 0 0 0 2px var(--tint); }
.name-editor, .panel { scroll-margin-top: 64px; }
.fragment-notice:not(:target) { display: none; }

/* Grids & Webhook Cards */
.cards, .detail-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr)); gap: 16px; align-items: start; margin-block: 16px; }
.cards > section, .detail-grid > section { margin-block: 0; }
.edit-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 215px), 1fr)); gap: 8px 18px; align-items: end; }
.card-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 330px), 1fr)); gap: 14px; }
.card { padding: 16px; border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); display: flex; flex-direction: column; gap: 10px; }
.card h3 { margin: 0; }
.card .actions { padding-top: 10px; border-top: 1px solid var(--hairline); }
.card form { margin: 0; }

/* Details Disclosure */
details.fold { border: 1px solid var(--line); border-radius: var(--radius-md); background: var(--surface); padding: 10px 14px; margin-block: 12px; }
details.fold > summary { font-weight: 600; font-size: 13.5px; color: var(--ink); list-style: none; display: flex; align-items: center; justify-content: space-between; gap: 8px; }
details.fold > summary::-webkit-details-marker { display: none; }
details.fold > summary::after { content: '展开'; font-size: 12px; color: var(--muted); font-weight: 500; }
details.fold[open] > summary::after { content: '收起'; }
details.fold[open] > summary { margin-bottom: 12px; padding-bottom: 8px; border-bottom: 1px solid var(--hairline); }
details.danger-fold { display: inline-block; }
details.danger-fold > summary { list-style: none; display: inline-flex; align-items: center; justify-content: center; min-height: 36px; padding: 6px 12px; border-radius: var(--radius-md); border: 1px solid var(--danger-line); color: var(--danger); background: var(--surface); font-size: 13.5px; font-weight: 550; }
details.danger-fold > summary::-webkit-details-marker { display: none; }
details.danger-fold > summary:hover { background: var(--danger-bg); border-color: var(--danger); }
details.danger-fold[open] { display: block; width: 100%; }
.trust-revoke form { max-width: 32rem; }
.trust-revoke :is(input:not([type=hidden]), textarea, select) { display: block; width: 100%; margin-top: 4px; }

/* Pills */
.pill { display: inline-flex; align-items: center; gap: 6px; padding: 2px 6px; border-radius: 5px; background: var(--subtle); color: var(--secondary); font-size: 12px; font-weight: 550; white-space: nowrap; }
.pill:is(.active,.pending,.off,.syncing)::before { content: ''; width: 6px; height: 6px; flex: none; border-radius: 50%; background: currentColor; }
.pill.active { background: var(--ok-bg); color: var(--ok); }
.pill.off { background: var(--danger-bg); color: var(--danger); }
.pill.pending { background: var(--warn-bg); color: var(--warn); }
.pill.owner { background: var(--owner-bg); color: var(--owner); }

/* Overview Compact Welcome Strip & Stats */
.hero { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 14px; padding: 16px 20px; background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); box-shadow: var(--shadow-xs); margin-bottom: 16px; }
.hero-copy { display: flex; align-items: center; gap: 14px; min-width: 0; }
.hero-copy h2 { font-size: 18px; margin: 0; }
.hero-copy p { color: var(--muted); margin: 3px 0 0; font-size: 13px; }
.hero-mascot { width: 48px; height: 48px; flex: none; object-fit: contain; border-radius: 12px; background: var(--tint); border: 1px solid var(--tint-line); }
.stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 165px), 1fr)); gap: 12px; margin-block: 16px; }
.stat { display: grid; gap: 6px; min-width: 0; padding: 14px 16px; border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); color: var(--ink); text-decoration: none; box-shadow: var(--shadow-xs); }
.stat:hover { border-color: var(--line-strong); background: var(--subtle); text-decoration: none; }
.stat .icon { box-sizing: content-box; color: var(--accent-text); padding: 6px; border-radius: 8px; background: var(--tint); }
.stat strong { font-size: 26px; line-height: 1.1; font-variant-numeric: tabular-nums; letter-spacing: -.02em; }
.stat span { color: var(--muted); font-size: 12.5px; }
.stat.is-alert { border-color: var(--warn-line); }

/* Auth Pages */
.auth { min-height: 100vh; display: grid; place-items: center; padding: 28px 16px; }
.auth-brand { margin-bottom: 16px; }
.auth-layout { width: 100%; max-width: 820px; display: grid; grid-template-columns: minmax(0, 1.05fr) minmax(0, 0.95fr); background: var(--surface); border: 1px solid var(--line); border-radius: 16px; overflow: hidden; box-shadow: var(--shadow-sm); }
.auth main { margin: 0; padding: clamp(24px, 4vw, 40px); max-width: none; }
.auth form { padding: 0; border: 0; border-radius: 0; }
.auth form button { width: 100%; min-height: 42px; }
.auth ul { display: flex; flex-wrap: wrap; gap: 16px; margin-top: 14px; }
.auth li { border: 0; padding: 0; }
.auth-art { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; padding: 28px; background: var(--tint); border-left: 1px solid var(--tint-line); text-align: center; }
.auth-mascot { width: min(72%, 220px); height: auto; }

/* Resource Drawer */
.drawer { position: fixed; inset: 0 0 0 auto; margin: 0; width: min(440px, 100%); height: 100%; max-height: 100%; max-width: 100%; border: 0; border-left: 1px solid var(--line); padding: 24px; color: var(--ink); background: var(--surface); overflow: auto; box-shadow: var(--shadow-lg); }
.drawer::backdrop { background: rgba(0, 0, 0, 0.45); backdrop-filter: blur(2px); }
.drawer h2 { margin: 14px 0 4px; font-size: 20px; }
.drawer label { margin-top: 18px; }
.split, .line:not([hidden]) { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.line { padding: 12px 0; border-bottom: 1px solid var(--hairline); flex-wrap: wrap; }
.line p { flex: 1; margin: 0; }
.line small { display: block; }
.line form { margin: 0; }
.line > form button { background: var(--accent); color: var(--accent-ink); border-color: var(--accent); }
.line summary { color: var(--danger); font-weight: 550; }
.line details[open] { flex-basis: 100%; }
.confirm { margin-top: 8px; padding: 11px 13px; border: 1px solid var(--danger-line); border-radius: var(--radius-md); background: var(--danger-bg); }
.confirm p { margin: 0 0 8px; color: var(--danger); }
.confirm form { display: inline; margin-right: 6px; }

/* Relationships Graph */
main:has(.relationship) { max-width: 1620px; padding: 20px clamp(16px, 2.6vw, 36px) 40px; }
main:has(.relationship) .page-heading { margin-bottom: 14px; }
.relationship { --graph-gap: clamp(34px, 4.5vw, 72px); border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); overflow: hidden; box-shadow: var(--shadow-xs); }
.relationship-bar, .relationship-footer, .relationship-tray-bar { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 14px; }
.relationship-bar { padding: 11px 16px; border-bottom: 1px solid var(--line); }
.relationship-account-picker { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.relationship-account-picker input[type=search] { width: 132px; min-height: 34px; margin: 0; padding: 4px 9px; font-size: 13px; }
#relationship-review { margin-inline-start: auto; font-size: 13px; border-color: var(--warn-line); background: var(--warn-bg); color: var(--warn); }
#relationship-review[aria-pressed=true] { background: var(--warn); color: #ffffff; border-color: var(--warn); }
#relationship-review-count { font-weight: 700; margin-inline-start: 2px; }
.relationship label { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; color: var(--muted); font-size: 13px; font-weight: 500; }
.relationship select { margin: 0; min-height: 34px; padding: 4px 9px; max-width: min(17rem, 100%); font-size: 13px; }
.relationship-views { display: inline-flex; gap: 2px; background: var(--subtle); border: 1px solid var(--line); border-radius: 9px; padding: 3px; }
.relationship-views button { min-height: 30px; border: 1px solid transparent; padding: 3px 10px; background: transparent; color: var(--secondary); font-size: 12.5px; border-radius: 6px; }
.relationship-views [aria-pressed=true] { border-color: var(--line); background: var(--surface); color: var(--ink); font-weight: 600; box-shadow: var(--shadow-xs); }
.relationship-views output { min-width: 38px; align-self: center; text-align: center; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.relationship-pbot-strip { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 12px; padding: 9px 16px; background: var(--tint); border-bottom: 1px solid var(--tint-line); font-size: 13px; }
.relationship-pbot-info { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
.relationship-work { display: grid; grid-template-columns: minmax(0, 1fr) clamp(320px, 27%, 380px); }
.relationship-main { min-width: 0; display: flex; flex-direction: column; }
.relationship-canvas { position: relative; isolation: isolate; max-height: 60vh; min-height: 360px; overflow: auto; background: var(--canvas-graph) radial-gradient(circle, var(--canvas-dot) 1px, transparent 1.2px) 0 0/20px 20px; }
.relationship-grid { position: relative; transform-origin: 0 0; min-height: 320px; min-width: calc(460px + var(--graph-gap) + var(--graph-gap)); display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--graph-gap); padding: 20px clamp(16px, 2vw, 28px) 26px; }
.relationship-column { display: flex; flex-direction: column; min-width: 0; }
.relationship-column h2 { color: var(--muted); font-size: 11.5px; text-transform: uppercase; letter-spacing: .04em; margin: 0 0 12px; }
.relationship-stack { display: flex; flex-direction: column; justify-content: center; flex: 1; gap: 10px; }
.relationship-node { position: relative; z-index: 1; min-width: 0; width: 100%; min-height: 58px; text-align: left; display: grid; gap: 7px; padding: 10px 12px; border-radius: 10px; border-color: var(--line); background: var(--surface); box-shadow: var(--shadow-xs); white-space: normal; }
.relationship-node:hover { background: var(--surface); border-color: var(--line-strong); }
.relationship-node[aria-pressed=true], .relationship-target { border-color: var(--accent); box-shadow: 0 0 0 2px var(--tint); }
.relationship-target { outline: 2px dashed var(--accent); outline-offset: 3px; }
.relationship-node-identity, .relationship-node-tags { display: flex; align-items: center; gap: 8px; min-width: 0; }
.relationship-node-title { display: grid; min-width: 0; gap: 1px; }
.relationship-node-tags { flex-wrap: wrap; gap: 4px; }
.relationship-symbol { display: grid; place-items: center; flex: none; width: 28px; height: 28px; border-radius: 7px; background: var(--subtle); color: var(--secondary); font-size: 13px; font-weight: 700; }
.relationship-node[data-kind=account] .relationship-symbol { background: var(--owner-bg); color: var(--owner); }
.relationship-node[data-kind=host] .relationship-symbol, .relationship-node[data-kind=bot] .relationship-symbol { background: var(--tint); color: var(--accent-text); }
.relationship-node strong { font-size: 13.5px; line-height: 1.3; overflow-wrap: anywhere; }
.relationship-node small, .relationship-kind { color: var(--muted); font-size: 11.5px; font-weight: 500; }
.relationship-empty { margin: 0; padding: 12px; color: var(--muted); border: 1px dashed var(--line-strong); border-radius: var(--radius-md); text-align: center; background: var(--surface); font-size: 12px; }
#relationship-wires { position: absolute; inset: 0 auto auto 0; pointer-events: none; }
.relationship-footer { justify-content: space-between; padding: 9px 16px; border-top: 1px solid var(--line); background: var(--surface); }
.relationship-legend { display: flex; flex-wrap: wrap; gap: 5px 14px; color: var(--muted); font-size: 11.5px; }
.relationship-legend span { display: inline-flex; gap: 5px; align-items: center; }
.relationship-legend span::before { content: ''; width: 13px; border-top: 2px solid var(--muted); }
.relationship-legend .legend-owner::before { border-color: var(--owner); }
.relationship-legend .legend-access::before { border-color: var(--accent); }
.relationship-legend .legend-pending::before { border-color: var(--warn); border-top-style: dashed; }
.relationship-trays { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 14px; padding: 9px 16px; background: var(--subtle); border-bottom: 1px solid var(--line); }
.relationship-tray-bar { font-size: 12.5px; }
.relationship-tray { min-width: 0; }
.relationship-tray h2 { color: var(--muted); font-size: 11px; margin: 0 0 4px; }
.relationship-tray > div { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.relationship-source, .relationship-ghost { text-align: left; border-color: var(--line-strong); border-style: dashed; border-radius: var(--radius-md); padding: 4px 10px; min-height: 32px; background: var(--surface); font-size: 12.5px; cursor: grab; touch-action: none; user-select: none; }
.relationship-source:hover { border-style: solid; border-color: var(--accent); color: var(--accent-text); }
.relationship-source::before { content: '＋'; color: var(--muted); margin-right: 4px; }
.relationship-ghost { position: fixed; z-index: 30; inset: 0 auto auto 0; pointer-events: none; border-style: solid; border-color: var(--accent); box-shadow: var(--shadow-sm); }
.relationship-inspector { padding: 16px 18px; min-width: 0; border-left: 1px solid var(--line); background: var(--surface); }
.relationship-inspector h2 { margin: 2px 0 10px; font-size: 18px; }
.relationship-inspector h3 { margin-block: 14px 6px; font-size: 13px; }
.relationship-inspector dl { grid-template-columns: minmax(68px, 34%) minmax(0, 1fr); gap: 5px 8px; font-size: 13px; }
.relationship-inspector a, .relationship-inspector p, .relationship-inspector summary { font-size: 13px; }
.relationship-more { display: inline-block; margin-top: 12px; font-weight: 550; }
.relationship-route, .relationship-confirm, .relationship-review-box, .relationship-sync { margin-block: 10px; padding: 11px 12px; border: 1px solid var(--line); border-radius: var(--radius-md); background: var(--subtle); }
.relationship-confirm { border-color: var(--tint-line); background: var(--tint); }
.relationship-sync { background: var(--warn-bg); border-color: var(--warn-line); color: var(--warn); }
.relationship-sync a { display: inline-block; }
.relationship-confirm h3, .relationship-review-box h3 { margin-top: 0; }
.relationship-route .pill { margin-inline-start: 5px; white-space: normal; }
.relationship-route button { display: block; font-size: 12px; padding: 3px 0; min-height: 30px; }
.relationship-access-row { border-bottom: 1px solid var(--hairline); padding: 8px 0; font-size: 13px; }
.relationship-access-link { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.relationship .pill { padding: 2px 7px; font-size: 11px; white-space: normal; }
.relationship .relation-owner { background: var(--owner-bg); color: var(--owner); }
.relationship .relation-access { background: var(--ok-bg); color: var(--ok); }
.relationship .relation-pending { background: var(--warn-bg); color: var(--warn); }
.relationship .relation-blocked { background: var(--subtle); color: var(--muted); }
.relationship-item { margin: 4px 0; background: var(--surface); border-color: var(--line); text-align: left; width: 100%; padding: 7px 10px; min-height: 36px; font-size: 13px; }
.relationship-form { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin: 8px 0 0; }
.relationship-form button { min-height: 32px; padding: 4px 10px; font-size: 12.5px; }
.relationship-create { border-top: 1px solid var(--line); padding: 10px 16px; font-size: 13px; background: var(--surface); }
.relationship-create p { color: var(--muted); }

/* Toast */
.toast { position: fixed; bottom: 20px; left: 50%; transform: translateX(-50%) translateY(14px); z-index: 60; padding: 9px 16px; border-radius: 999px; background: var(--ink); color: var(--surface); font-size: 13px; font-weight: 500; box-shadow: var(--shadow-lg); opacity: 0; pointer-events: none; transition: opacity .18s, transform .18s; }
.toast.show { opacity: 1; transform: translateX(-50%) translateY(0); }

/* Redesigned Console Primitives */
.nav-badge { margin-inline-start: auto; padding: 1px 7px; border-radius: 999px; font-size: 11px; font-weight: 700; background: var(--warn-bg); color: var(--warn); font-variant-numeric: tabular-nums; }
.entity-hero { padding: 18px 20px; border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); box-shadow: var(--shadow-xs); margin-bottom: 16px; }
.entity-hero-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px 16px; }
.entity-hero-id { display: flex; align-items: center; gap: 14px; min-width: 0; }
.entity-avatar { display: grid; place-items: center; flex: none; width: 46px; height: 46px; border-radius: 12px; background: var(--tint); border: 1px solid var(--tint-line); color: var(--accent-text); font-weight: 700; font-size: 18px; }
.entity-hero h1, .entity-hero h2 { margin: 0; font-size: 20px; }
.entity-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; margin-top: 4px; color: var(--muted); font-size: 12.5px; }
.compact-rename { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--hairline); }
.compact-rename > summary { font-size: 12.5px; color: var(--secondary); font-weight: 600; display: inline-flex; align-items: center; gap: 5px; list-style: none; padding: 4px 10px; border-radius: var(--radius-md); border: 1px solid var(--line); background: var(--subtle); }
.compact-rename > summary::-webkit-details-marker { display: none; }
.compact-rename > summary:hover { color: var(--ink); border-color: var(--line-strong); }
.compact-rename[open] > summary { margin-bottom: 10px; }
.compact-rename:target { border-color: var(--accent); }
.tab-panels > [data-tab-panel][hidden] { display: none !important; }
.bot-metrics { display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; padding: 18px 0; margin-bottom: 20px; border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); box-shadow: var(--shadow-xs); }
.bot-metrics > * { display: grid; grid-template-columns: auto 1fr; align-items: center; gap: 6px 8px; padding-inline: clamp(14px, 2vw, 32px); color: var(--muted); font-size: 13px; }
.bot-metrics > * + * { border-left: 1px solid var(--line); }
.bot-metrics .icon { color: var(--accent-text); }
.bot-metrics strong { grid-column: 1/-1; color: var(--ink); font-size: 26px; line-height: 1.25; font-variant-numeric: tabular-nums; }
.bot-metrics small { font-size: 12px; font-weight: 500; white-space: nowrap; }
.bot-metrics a :is(.icon,strong) { color: var(--warn); }
.bot-catalog .tabs { display: flex; margin: 0; padding: 0; gap: 0 22px; background: none; border: 0; border-bottom: 1px solid var(--line); border-radius: 0; }
.bot-catalog .tabs button[role=tab] { min-height: 44px; padding: 4px 2px; border: none; border-bottom: 2px solid transparent; border-radius: 0; background: none; box-shadow: none; font-size: 14px; }
.bot-catalog .tabs button[role=tab][aria-selected=true] { background: transparent; color: var(--accent-text); border-bottom-color: currentColor; box-shadow: none; }
.bot-catalog .tab-count { padding: 0; font-size: 12px; background: none; }
.bot-catalog progress { display: block; margin-block: 5px; width: 100%; min-width: 64px; height: 5px; border: 0; border-radius: 3px; overflow: hidden; appearance: none; background: var(--line); --fill: var(--accent); }
.bot-catalog progress.full { --fill: var(--warn); }
.bot-catalog progress::-webkit-progress-bar { background: var(--line); }
.bot-catalog progress::-webkit-progress-value { background: var(--fill); }
.bot-catalog progress::-moz-progress-bar { background: var(--fill); }
.bot-checklist { margin: 0; padding: 0; list-style: none; }
.bot-checklist li::before { content: '✓'; color: var(--accent-text); margin-right: 8px; }
.bot-catalog .frame td { overflow-wrap: anywhere; }
.bot-catalog td details.identifier > summary { color: var(--muted); font-variant-numeric: tabular-nums; }
.bot-catalog details:not(.danger-fold) > summary::marker { font-size: .8em; }
.bot-catalog td .pill, .trust-dashboard td .pill { background: transparent; padding-inline: 0 5px; }
.bot-catalog td:last-child :is(summary, button, .button), .bot-catalog td > a { white-space: nowrap; }
.bot-catalog details:not(.danger-fold) > summary { color: var(--accent-text); cursor: pointer; white-space: nowrap; }
.bot-catalog details[open] { min-width: 9rem; overflow-wrap: anywhere; }
.bot-catalog details[open] > summary { margin-bottom: 6px; }
.tabs button[role=tab] { padding: 6px 12px; min-height: 34px; display: inline-flex; align-items: center; gap: 6px; border-radius: 7px; border: 1px solid transparent; background: transparent; color: var(--secondary); font-size: 13px; font-weight: 500; }
.tabs button[role=tab]:hover { color: var(--ink); background: transparent; }
.tabs button[role=tab][aria-selected=true] { background: var(--surface); color: var(--ink); border-color: var(--line); font-weight: 600; box-shadow: var(--shadow-xs); }
.tab-count { font-size: 11px; padding: 1px 6px; border-radius: 999px; background: var(--subtle); color: var(--muted); font-variant-numeric: tabular-nums; }
.diag-strip { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); gap: 8px; margin-block: 12px; }
.diag-item { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 11px; border-radius: var(--radius-md); border: 1px solid var(--line); background: var(--subtle); font-size: 12.5px; }
.diag-item.ok { border-color: color-mix(in srgb, var(--ok) 32%, var(--line)); }
.diag-item.warn { border-color: var(--warn-line); background: var(--warn-bg); }
.diag-mark { font-weight: 700; margin-inline-end: 4px; }
.diag-item.ok .diag-mark { color: var(--ok); }
.diag-item.warn .diag-mark { color: var(--warn); }
.inbox-list, .perm-list { display: flex; flex-direction: column; gap: 8px; }
.inbox-row, .perm-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px 14px; padding: 11px 14px; border: 1px solid var(--line); border-radius: var(--radius-md); background: var(--subtle); }
.inbox-info, .perm-info { min-width: 0; flex: 1; display: grid; gap: 3px; }
.inbox-actions, .perm-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.inbox-actions form, .perm-actions form { margin: 0; display: inline-flex; }
.wizard-panel { border-color: var(--tint-line); }
.wizard-steps { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 155px), 1fr)); gap: 8px; margin: 12px 0 16px; padding-bottom: 14px; border-bottom: 1px solid var(--hairline); }
.wizard-step { display: flex; align-items: center; gap: 8px; font-size: 12.5px; font-weight: 600; color: var(--muted); }
.wizard-step-num { display: grid; place-items: center; width: 24px; height: 24px; flex: none; border-radius: 50%; border: 1px solid var(--line-strong); background: var(--subtle); font-size: 11.5px; }
.wizard-step.done { color: var(--ok); }
.wizard-step.done .wizard-step-num { background: var(--ok-bg); border-color: var(--ok); color: var(--ok); }
.wizard-step.current { color: var(--accent-text); }
.wizard-step.current .wizard-step-num { background: var(--tint); border-color: var(--accent); color: var(--accent-text); }
.onboarding-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); gap: 10px; margin-top: 10px; }
.onboarding-step { padding: 12px 14px; border: 1px solid var(--line); border-radius: var(--radius-md); background: var(--subtle); }
.onboarding-step strong { display: block; margin-top: 4px; font-size: 13.5px; }
.onboarding-step p { margin: 4px 0 0; font-size: 12.5px; color: var(--muted); }
.nas-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr)); gap: 16px; margin-top: 14px; }
.nas-col { padding: 14px; border: 1px solid var(--line); border-radius: var(--radius-md); background: var(--surface); }
.nas-col h3 { margin: 0 0 4px; }
.nas-col > p { margin: 0 0 12px; font-size: 12.5px; }
@keyframes cetusPulse { 0%, 100% { opacity: 1; } 50% { opacity: .45; } }
.pill.syncing { background: var(--warn-bg); color: var(--warn); animation: cetusPulse 1.2s ease-in-out infinite; }
.notice.is-syncing { background: var(--warn-bg); border-color: var(--warn-line); color: var(--warn); }
.drawer-header-meta { margin: 4px 0 10px; color: var(--muted); font-size: 12.5px; }
.artifact-builder { display: grid; gap: 10px; padding: 12px; border: 1px solid var(--line); border-radius: var(--radius-md); background: var(--subtle); margin-block: 8px; }
.audit-entry-title { font-weight: 600; color: var(--ink); }

/* Account Bot Policy & UTC Usage */
.bot-fieldset { border: 1px solid var(--line); border-radius: var(--radius-md); padding: 12px 14px; margin: 14px 0; background: var(--surface); }
.bot-fieldset legend { padding: 0 6px; font-weight: 650; font-size: 13.5px; color: var(--ink); }
.check-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 230px), 1fr)); gap: 8px; margin-top: 8px; }
.check-card { display: flex; align-items: flex-start; gap: 9px; padding: 9px 11px; border: 1px solid var(--line); border-radius: var(--radius-md); background: var(--subtle); cursor: pointer; font-weight: 500; }
.check-card:hover { border-color: var(--line-strong); }
.check-card:has(input:checked) { border-color: var(--accent); background: var(--tint); }
.check-card input[type=checkbox] { margin-top: 3px; flex: none; accent-color: var(--accent); }
.check-card-body { min-width: 0; display: grid; gap: 2px; }
.check-card-body strong { font-size: 13px; font-weight: 600; color: var(--ink); overflow-wrap: anywhere; }
.check-card-body small { font-size: 11.5px; color: var(--muted); font-weight: 400; }
.usage-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 165px), 1fr)); gap: 10px; margin-block: 12px; }
.usage-card { padding: 10px 12px; border: 1px solid var(--line); border-radius: var(--radius-md); background: var(--subtle); display: grid; gap: 5px; }
.usage-card strong { font-size: 15px; font-variant-numeric: tabular-nums; color: var(--ink); }
.usage-card span { font-size: 12px; color: var(--muted); }
.quota-progress { width: 100%; height: 6px; border: 0; border-radius: 999px; background: var(--line); accent-color: var(--accent); overflow: hidden; }
.quota-progress.is-warn { accent-color: var(--warn); }
.quota-progress.is-full { accent-color: var(--danger); }
.bot-model-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; }

/* Responsive (D1: ≤768px 固定顶栏 + 原生抽屉 + 44px 热区) */
.trust-dashboard > .cards { align-items: stretch; }
.trust-health { --tone: var(--ok); display: flex; flex-wrap: wrap; gap: 16px 32px; align-items: center; justify-content: space-between; }
.trust-health.pending { --tone: var(--warn); }
.trust-health.off, .trust-health .error { --tone: var(--danger); color: var(--danger); }
.trust-health > div:first-child { display: flex; align-items: center; gap: 12px; color: var(--tone); }
.trust-health h3 { margin: 0; color: inherit; font-size: 18px; }
.trust-health .icon { width: 44px; height: 44px; padding: 11px; border-radius: 12px; background: color-mix(in srgb, currentColor 10%, transparent); }
.trust-health small { display: block; margin-bottom: 4px; }
.trust-health strong { margin-right: 6px; }
.trust-health details[open] { flex-basis: 100%; min-width: 0; }
.trust-health summary { color: var(--accent-text); }
.trust-schedule li { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.trust-schedule li::before { content: ''; width: 7px; height: 7px; border: 2px solid var(--accent); border-radius: 50%; }
.trust-schedule time { margin-left: auto; font-variant-numeric: tabular-nums; }
.trust-dashboard details.trust-revoke { display: block; }
.trust-dashboard details.trust-revoke > summary { display: flex; justify-content: space-between; padding: 10px 14px; }
.trust-revoke summary::after { content: '展开'; font-size: 12px; }
.trust-revoke[open] summary::after { content: '收起'; }
@media (min-width: 1181px) and (max-width: 1280px) {
  .bot-catalog :is(th,td) { padding-inline: 9px; }
}
@media (max-width: 1180px) {
  :is(.bot-catalog,.trust-dashboard) .frame { max-height: none; }
  .stackable, .stackable tbody, .stackable tr:not([hidden]) { display: block; }
  .stackable thead { position: absolute; clip-path: inset(50%); width: 1px; height: 1px; overflow: hidden; }
  .stackable tr { padding: 12px 16px; border-bottom: 1px solid var(--line); }
  .frame .stackable td { display: flow-root; border: none; padding: 5px 0 5px 8rem; overflow-wrap: anywhere; }
  .stackable td::before { content: attr(data-label); float: left; margin-left: -8rem; width: 7.5rem; color: var(--muted); font-size: 12px; }
  .frame .stackable td:first-child { padding: 6px 0 10px; margin-bottom: 6px; font-size: 15px; border-bottom: 1px solid var(--hairline); }
  .stackable td:first-child::before { content: none; }
  .stackable td:last-child:has(.danger-fold[open]) { padding-left: 0; }
  .stackable td:has(.danger-fold[open])::before { content: none; }
  .bot-catalog details[open] { min-width: 0; }
}
@media (max-width: 700px) {
  .bot-metrics { grid-auto-flow: row; grid-template-columns: repeat(2, 1fr); row-gap: 16px; margin-bottom: 12px; }
  .bot-metrics > :nth-child(odd) { border-left: 0; }
  .bot-metrics a { grid-column: 1/-1; display: flex; border-top: 1px solid var(--line); padding-top: 12px; }
  .bot-metrics a strong { margin-left: auto; font-size: 16px; }
  .bot-metrics small { display: inline-block; }
  .bot-catalog .tabs { display: grid; grid-template-columns: repeat(2,1fr); gap: 4px; border: 0; }
  .bot-catalog .tabs button[role=tab] { justify-content: center; border: 0; border-radius: 8px; }
  .bot-catalog .tabs button[role=tab][aria-selected=true] { background: var(--tint); }
  .bot-catalog .table-tools { width: 100%; }
  .bot-catalog .search-field { flex: 1; min-width: 10rem; }
  .bot-catalog .search-field input[type=search] { width: 100%; }
  .frame .stackable td:not(:first-child):not(:has(.danger-fold[open])) { padding-left: 6.5rem; }
  .stackable td::before { margin-left: -6.5rem; width: 6rem; }
  .trust-health { flex-direction: column; align-items: stretch; }
}
@media (max-width: 1060px) {
  .relationship-work { grid-template-columns: minmax(0, 1fr); }
  .relationship-inspector { border-top: 1px solid var(--line); border-left: 0; }
}
@media (max-width: 980px) { :root { --sidebar: 206px; } }
@media (max-width: 768px) {
  .sidebar { display: none; }
  .mobile-nav-btn { display: inline-flex; }
  .shell { margin-left: 0; }
  .top { padding: 8px 14px; }
  main { padding: 18px 14px 40px; }
  button, .button, .side a, input:not([type=hidden], [type=checkbox], [type=radio]), select, textarea, details.danger-fold > summary { min-height: 44px; }
  .auth-layout { grid-template-columns: 1fr; }
  .auth-art { display: none; }
  th, td { padding: 10px 12px; }
  dl { grid-template-columns: 1fr; gap: 3px; }
  dl dt { margin-top: 6px; }
}
@media (max-width: 470px) {
  .stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .relationship-bar label { flex-basis: 100%; }
}
`;

export const CONSOLE_STYLE_SOURCE = `'sha256-${createHash('sha256').update(CONSOLE_STYLE).digest('base64')}'`;
