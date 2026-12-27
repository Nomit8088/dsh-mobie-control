import { createHash } from 'node:crypto';

// Only these static bytes are authorized by the console's style-src policy.
export const CONSOLE_STYLE = `
:root {
  color-scheme: light dark;
  --font-sans: 'Segoe UI Variable', 'Microsoft YaHei UI', 'PingFang SC', system-ui, sans-serif;
  --font-mono: 'Cascadia Mono', Consolas, ui-monospace, monospace;
  --canvas: light-dark(#f5f7fb, #101622);
  --surface: light-dark(#fff, #171f30);
  --sidebar-bg: var(--surface);
  --header-bg: var(--surface);
  --subtle: light-dark(#f5f7fb, #202b40);
  --hover: light-dark(#f3f6ff, #202d48);
  --code-bg: var(--subtle);
  --line: light-dark(#dce4f3, #334059);
  --line-strong: light-dark(#c4d1ea, #536583);
  --hairline: var(--line);
  --ink: light-dark(#192339, #ecf0fa);
  --secondary: light-dark(#344564, #ced8ea);
  --muted: light-dark(#536482, #adbad0);
  --accent: light-dark(#3154c6, #385ecf);
  --accent-dark: #2646af;
  --accent-text: light-dark(#2c4fc4, #a3bcff);
  --accent-ink: white;
  --tint: light-dark(#e9efff, #22355c);
  --tint-line: light-dark(#c4d2fe, #3e5689);
  --ok: light-dark(#006851, #65dcbb);
  --ok-bg: light-dark(#e3f7ee, #16372f);
  --warn: light-dark(#8e4804, #ffc578);
  --warn-bg: light-dark(#fff5df, #392e22);
  --warn-line: light-dark(#f3d495, #725134);
  --danger: light-dark(#ac2038, #ff96a3);
  --danger-dark: #921931;
  --danger-bg: light-dark(#ffedf0, #40252e);
  --danger-line: light-dark(#efb7c2, #794054);
  --owner: light-dark(#6236a6, #d0afff);
  --owner-bg: light-dark(#f2ebff, #34274d);
  --canvas-dot: var(--line-strong);
  --canvas-graph: var(--canvas);
  --radius: 12px;
  --radius-md: 8px;
  --radius-sm: 6px;
  --sidebar: 13.3rem;
  --shadow-xs: 0 2px 5px rgb(24 42 88 / 2%);
  --shadow-sm: 0 4px 12px rgb(24 42 88 / 6%);
  --shadow-lg: 0 14px 46px rgb(10 23 54 / 18%);
  font: 100%/1.6 var(--font-sans);
  color: var(--ink);
  background: var(--canvas);
  scroll-padding-top: 5rem;
}
:root[data-theme=light] { color-scheme: light; }
:root[data-theme=dark] { color-scheme: dark; }
:root.large-text { font-size: 125%; }
body { font-size: .875rem; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; container: viewport / inline-size; }
body:has(dialog:modal) { overflow: hidden; }
:where(main, nav, aside, section, article, header, footer, div, label, fieldset, button, input, select, textarea, form, summary, details, span, a, strong) { min-width: 0; }
dialog, body, input, select, textarea { color: var(--ink); }
pre { white-space: pre-wrap; overflow-wrap: anywhere; }
button, a, select, label, summary { touch-action: manipulation; }
small { font-size: .8rem; }
fieldset { border: 1px solid var(--line); border-radius: var(--radius-md); margin-inline: 0; padding: .8rem; }
legend { font-weight: 650; max-width: 100%; }
input:is([type=checkbox], [type=radio]) { accent-color: var(--accent); width: 1rem; height: 1rem; margin: 0 .35rem 0 0; vertical-align: -.15rem; flex: none; }
input:not([type=hidden],[type=checkbox],[type=radio]), select, textarea { border-color: light-dark(#8191ad,#7386a6); }
time[role=button] { cursor: pointer; }
time[role=button]:hover { text-decoration: underline dotted; }
label:has(input[type=checkbox]), label:has(input[type=radio]) { cursor: pointer; }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body { margin: 0; -webkit-font-smoothing: antialiased; }
img { display: block; max-width: 100%; }
a { color: var(--accent-text); text-decoration: none; text-underline-offset: 3px; }
a:hover { text-decoration: underline; }
:focus-visible { outline: 3px solid var(--accent-text); outline-offset: 2px; }
.skip { position: fixed; top: .5rem; left: 1rem; z-index: 40; background: var(--surface); color: var(--ink); border: 1px solid var(--line); border-radius: var(--radius-sm); padding: .6rem .9rem; clip-path: inset(50%); }
.skip:focus { clip-path: none; }
.icon { flex: none; vertical-align: middle; width: 18px; height: 18px; }

/* Sidebar & Navigation */
.sidebar { position: fixed; inset: 0 auto 0 0; width: var(--sidebar); overflow-y: auto; display: flex; flex-direction: column; padding: 16px 12px; background: var(--sidebar-bg); border-right: 1px solid var(--line); color: var(--ink); z-index: 10; }
.brand, .person, .side a { display: flex; align-items: center; gap: 10px; color: inherit; text-decoration: none; }
.brand:hover, .person:hover, .side a:hover { text-decoration: none; }
.brand { width: max-content; padding: 2px 6px 16px; font-size: 1.35rem; line-height: 1.1; letter-spacing: -.02em; font-weight: 700; }
.brand small { display: block; margin-top: 2px; font-size: 0.775rem; letter-spacing: .14em; color: var(--muted); font-weight: 600; }
.mark { width: 36px; height: 36px; flex: none; object-fit: contain; }
.side { min-height: 0; overflow-y: auto; margin-top: 12px; display: flex; flex-direction: column; gap: 14px; }
.nav-group { display: flex; flex-direction: column; gap: 2px; }
.nav-group-title { padding: 0 10px 4px; font-size: 0.775rem; font-weight: 600; color: var(--muted); letter-spacing: .04em; }
.side a { min-height: 38px; padding: 6px 10px; border: 1px solid transparent; border-radius: var(--radius-md); color: var(--secondary); font-size: 0.844rem; font-weight: 500; white-space: normal; }
.side a:hover { background: var(--subtle); color: var(--ink); }
.side a:is([aria-current], .selected) { background: var(--tint); border-color: transparent; color: var(--accent-text); font-weight: 650; }
.side .icon { color: currentColor; opacity: .85; }
.person { max-height: 30vh; overflow: auto; flex-shrink: 0; margin-top: auto; padding: 10px 8px 4px; border-top: 1px solid var(--hairline); }
.person-link { display: flex; align-items: center; gap: 10px; padding: 7px 8px; border-radius: var(--radius-md); color: var(--ink); text-decoration: none; width: 100%; }
.person-link:hover { background: var(--subtle); text-decoration: none; }
.person-name { flex: 1; min-width: 0; font-size: 0.813rem; font-weight: 600; overflow-wrap: anywhere; }
.person-name small { display: block; color: var(--muted); font-size: 0.775rem; font-weight: 400; }
.avatar { display: grid; place-items: center; flex: none; width: 32px; height: 32px; border-radius: 9px; background: var(--tint); border: 1px solid var(--tint-line); color: var(--accent-text); font-weight: 700; font-size: 0.813rem; }

/* Shell & Topbar */
.shell { margin-left: var(--sidebar); min-height: 100vh; display: flex; flex-direction: column; }
.top { position: sticky; top: 0; z-index: 20; display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 60px; padding: 8px clamp(16px, 3vw, 36px); border-bottom: 1px solid var(--line); background: var(--header-bg); backdrop-filter: blur(10px); color: var(--muted); font-size: 0.813rem; }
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
h1 { margin: 0; font-size: 1.6rem; font-weight: 680; letter-spacing: -.025em; }
h2 { margin: 0 0 14px; font-size: 1rem; font-weight: 650; letter-spacing: -.01em; }
h3 { margin: 0 0 10px; font-size: 0.906rem; font-weight: 650; }
h4 { margin: 14px 0 8px; font-size: 0.844rem; font-weight: 650; }
p { margin-block: 8px; }
section, .panel, main > .scroll { margin-block: 16px; }
main section, .panel, main > dl { border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); padding: clamp(16px, 2vw, 20px); box-shadow: var(--shadow-xs); }
main > form { margin-block: 14px; }
main > form.form-card { border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); padding: clamp(16px, 2vw, 20px); box-shadow: var(--shadow-xs); }
main section > :last-child, .panel > :last-child { margin-bottom: 0; }
small, .muted, dt { color: var(--muted); }

/* Tables */
.table-card, .scroll { border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); box-shadow: var(--shadow-xs); margin-block: 16px; overflow: hidden; }
.table-heading { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px 16px; padding: 13px 16px; }
.table-heading h3 { margin: 0; }
.table-tools { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; }
.table-tools label { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; font-size: 0.781rem; color: var(--muted); }
.table-tools [role=status] { color: var(--muted); font-size: 0.775rem; font-variant-numeric: tabular-nums; }
.search-field { display: flex; align-items: center; position: relative; }
.search-field .icon { position: absolute; inset-inline-start: 10px; width: 15px; height: 15px; color: var(--muted); pointer-events: none; }
.search-field input[type=search] { width: min(15rem, 100%); margin: 0; min-height: 38px; padding-inline-start: 32px; font-size: 0.813rem; }
table { width: 100%; border-spacing: 0; font-size: 0.844rem; }
caption { text-align: start; font-weight: 650; padding: 12px 14px; }
th, td { text-align: start; vertical-align: middle; padding: .8rem 1rem; border-bottom: 1px solid var(--line); }
th { font-weight: 600; font-size: 0.775rem; color: var(--muted); white-space: normal; }
thead { position: sticky; top: 0; background: var(--subtle); z-index: 1; }
tbody tr:hover { background: var(--hover); }
tr:last-child td { border: 0; }
td small { display: block; margin-top: 2px; }
.entity { font-weight: 600; color: var(--ink); text-decoration: none; overflow-wrap: anywhere; }
.entity:hover { color: var(--accent-text); text-decoration: underline; }
.identifier { display: block; color: var(--muted); font-size: 0.775rem; }
.operation-meta { display: block; margin-block-start: 3px; color: var(--muted); font-size: 0.775rem; }
.empty { padding: 16px 18px; border: 1px dashed var(--line-strong); border-radius: var(--radius-md); background: var(--subtle); color: var(--muted); }
.empty strong { color: var(--ink); }
.empty p { margin: 4px 0 0; font-size: 0.813rem; }
.filter-empty { margin: 12px; }

/* Lists & Audit */
main ul { list-style: none; padding: 0; margin: 0; }
main li { padding: 10px 0; border-bottom: 1px solid var(--hairline); }
main li:last-child { border-bottom: 0; }
.audit-list li { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; font-size: 0.813rem; }
dl { display: grid; grid-template-columns: min(32%, 11rem) minmax(0, 1fr); gap: 8px 14px; margin-block: 10px; font-size: 0.844rem; }
dd { margin: 0; white-space: pre-wrap; min-width: 0; }
code { font: .8rem/1.45 var(--font-mono); background: var(--code-bg); padding: 1px 5px; border-radius: 5px; overflow-wrap: anywhere; }
time { font-variant-numeric: tabular-nums; }

/* Copyable Secret / Code */
.secret-box { border-color: var(--tint-line); background: var(--tint); }
.secret-code-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 10px 0; padding: 10px 12px; background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius-md); }
.secret-code-row code { flex: 1; background: transparent; padding: 0; font-size: 0.875rem; font-weight: 600; letter-spacing: .02em; }
.copy-btn { min-height: 32px; padding: 4px 10px; font-size: 0.781rem; }

/* Forms & Buttons */
label, form small { display: block; }
form p { margin-block: 10px; }
form label { font-weight: 600; font-size: 0.813rem; }
button, input, select, textarea, .button { font: inherit; color: var(--ink); border: 1px solid var(--line-strong); border-radius: var(--radius-md); background: var(--surface); padding: 6px 12px; max-width: 100%; }
input:not([type=hidden], [type=checkbox], [type=radio]), select, textarea { display: block; margin-block: 5px 8px; min-height: 38px; }
input:not([type=hidden], [type=checkbox], [type=radio]), textarea { width: min(100%, 28rem); }
input:focus, select:focus, textarea:focus { border-color: var(--accent); outline: 2px solid var(--accent-text); outline-offset: 1px; }
button, .button { min-height: 36px; font-weight: 550; font-size: 0.844rem; transition: background .12s, border-color .12s; }
button, summary { cursor: pointer; }
button:hover, .button:hover { background: var(--subtle); color: var(--ink); text-decoration: none; }
button:disabled { opacity: .6; cursor: not-allowed; }
.button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; text-decoration: none; white-space: normal; }
.button .icon, button .icon { width: 15px; height: 15px; }
.button-quiet { border-color: transparent; background: transparent; color: var(--secondary); }
.button-quiet:hover { background: var(--subtle); color: var(--ink); }
.button-primary, .auth form button, .name-editor button { color: var(--accent-ink); background: var(--accent); border-color: var(--accent); }
.button-primary:hover, .auth form button:hover, .name-editor button:hover { color: var(--accent-ink); background: var(--accent-dark); border-color: var(--accent-dark); }
.button-danger, button.danger { color: var(--danger); background: var(--surface); border-color: var(--danger-line); }
.button-danger:hover, button.danger:hover { color: var(--danger); background: var(--danger-bg); border-color: var(--danger); }
.button-danger-solid { color: #ffffff; background: #ae263a; border-color: #ae263a; }
.button-danger-solid:hover { color: #ffffff; background: var(--danger-dark); border-color: var(--danger-dark); }
.inline-form { display: inline-flex; align-items: center; margin: 0; }
form { margin-block: 10px; }

/* Notices & Alerts */
.error, [role=alert] { padding: 11px 14px; background: var(--danger-bg); color: var(--danger); border: 1px solid var(--danger-line); border-radius: var(--radius-md); font-size: 0.844rem; }
.notice { padding: 11px 14px; border: 1px solid var(--tint-line); border-radius: var(--radius-md); background: var(--tint); color: var(--ink); font-size: 0.844rem; }
.name-editor:target, .panel:target { border-color: var(--accent); box-shadow: 0 0 0 2px var(--tint); }
.name-editor, .panel { scroll-margin-top: 64px; }
.fragment-notice:not(:target) { display: none; }

/* Grids & Webhook Cards */
.cards, .detail-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 20rem), 1fr)); gap: 16px; align-items: start; margin-block: 16px; }
.cards > section, .detail-grid > section { margin-block: 0; }
.edit-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 13.5rem), 1fr)); gap: 8px 18px; align-items: end; }
.card-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 21rem), 1fr)); gap: 14px; }
.card { padding: 16px; border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); display: flex; flex-direction: column; gap: 10px; }
.card h3 { margin: 0; }
.card .actions { padding-top: 10px; border-top: 1px solid var(--hairline); }
.card form { margin: 0; }

/* Details Disclosure */
details.fold { border: 1px solid var(--line); border-radius: var(--radius-md); background: var(--surface); padding: 10px 14px; margin-block: 12px; }
details.fold > summary { font-weight: 600; font-size: 0.844rem; color: var(--ink); list-style: none; display: flex; align-items: center; justify-content: space-between; gap: 8px; }
details.fold > summary::-webkit-details-marker { display: none; }
details.fold > summary::after { content: '展开'; font-size: 0.775rem; color: var(--muted); font-weight: 500; }
details.fold[open] > summary::after { content: '收起'; }
details.fold[open] > summary { margin-bottom: 12px; padding-bottom: 8px; border-bottom: 1px solid var(--hairline); }
details.danger-fold { display: inline-block; }
details.danger-fold > summary { list-style: none; display: inline-flex; align-items: center; justify-content: center; min-height: 36px; padding: 6px 12px; border-radius: var(--radius-md); border: 1px solid var(--danger-line); color: var(--danger); background: var(--surface); font-size: 0.844rem; font-weight: 550; }
details.danger-fold > summary::-webkit-details-marker { display: none; }
details.danger-fold > summary:hover { background: var(--danger-bg); border-color: var(--danger); }
details.danger-fold[open] { display: block; width: 100%; }
.trust-revoke form { max-width: 32rem; }
.trust-revoke :is(input:not([type=hidden]), textarea, select) { display: block; width: 100%; margin-top: 4px; }

/* Pills */
.pill { display: inline-flex; align-items: center; gap: 6px; padding: 2px 6px; border-radius: 5px; background: var(--subtle); color: var(--secondary); font-size: 0.775rem; font-weight: 550; white-space: normal; }
.pill:is(.active,.pending,.off,.syncing)::before { content: ''; width: 6px; height: 6px; flex: none; border-radius: 50%; background: currentColor; }
.pill.active { background: var(--ok-bg); color: var(--ok); }
.pill.off { background: var(--danger-bg); color: var(--danger); }
.pill.pending { background: var(--warn-bg); color: var(--warn); }
.pill.owner { background: var(--owner-bg); color: var(--owner); }

/* Overview */
.hero { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 14px; padding: 16px 20px; background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); box-shadow: var(--shadow-xs); margin-bottom: 16px; }
.hero-copy { display: flex; align-items: center; gap: 14px; min-width: 0; }
.hero-copy h2 { font-size: 1.125rem; margin: 0; }
.hero-copy p { color: var(--muted); margin: 3px 0 0; font-size: 0.813rem; }
.hero-mascot { width: 48px; height: 48px; flex: none; object-fit: contain; border-radius: 12px; background: var(--tint); border: 1px solid var(--tint-line); }
.auth form { padding: 0; border: 0; border-radius: 0; }
.auth form button { width: 100%; min-height: 42px; }
.auth ul { display: flex; flex-wrap: wrap; gap: 16px; margin-top: 14px; }
.auth li { border: 0; padding: 0; }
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
.relationship-account-picker input[type=search] { width: 132px; min-height: 34px; margin: 0; padding: 4px 9px; font-size: 0.813rem; }
#relationship-review { margin-inline-start: auto; font-size: 0.813rem; border-color: var(--warn-line); background: var(--warn-bg); color: var(--warn); }
#relationship-review[aria-pressed=true] { background: var(--warn); color: #ffffff; border-color: var(--warn); }
#relationship-review-count { font-weight: 700; margin-inline-start: 2px; }
.relationship label { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; color: var(--muted); font-size: 0.813rem; font-weight: 500; }
.relationship select { margin: 0; min-height: 34px; padding: 4px 9px; max-width: min(17rem, 100%); font-size: 0.813rem; }
.relationship-views { display: inline-flex; gap: 2px; background: var(--subtle); border: 1px solid var(--line); border-radius: 9px; padding: 3px; }
.relationship-views button { min-height: 30px; border: 1px solid transparent; padding: 3px 10px; background: transparent; color: var(--secondary); font-size: 0.781rem; border-radius: 6px; }
.relationship-views [aria-pressed=true] { border-color: var(--line); background: var(--surface); color: var(--ink); font-weight: 600; box-shadow: var(--shadow-xs); }
.relationship-views output { min-width: 38px; align-self: center; text-align: center; color: var(--muted); font-size: 0.775rem; font-variant-numeric: tabular-nums; }
.relationship-pbot-strip { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 12px; padding: 9px 16px; background: var(--tint); border-bottom: 1px solid var(--tint-line); font-size: 0.813rem; }
.relationship-pbot-info { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
.relationship-work { display: grid; grid-template-columns: minmax(0, 1fr) clamp(320px, 27%, 380px); }
.relationship-main { min-width: 0; display: flex; flex-direction: column; }
.relationship-canvas { position: relative; isolation: isolate; max-height: 60vh; min-height: 360px; overflow: auto; background: var(--canvas-graph) radial-gradient(circle, var(--canvas-dot) 1px, transparent 1.2px) 0 0/20px 20px; }
.relationship-grid { position: relative; transform-origin: 0 0; min-height: 320px; min-width: calc(460px + var(--graph-gap) + var(--graph-gap)); display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--graph-gap); padding: 20px clamp(16px, 2vw, 28px) 26px; }
.relationship-column { display: flex; flex-direction: column; min-width: 0; }
.relationship-column h2 { color: var(--muted); font-size: 0.775rem; text-transform: uppercase; letter-spacing: .04em; margin: 0 0 12px; }
.relationship-stack { display: flex; flex-direction: column; justify-content: center; flex: 1; gap: 10px; }
.relationship-node { position: relative; z-index: 1; min-width: 0; width: 100%; min-height: 58px; text-align: left; display: grid; gap: 7px; padding: 10px 12px; border-radius: 10px; border-color: var(--line); background: var(--surface); box-shadow: var(--shadow-xs); white-space: normal; }
.relationship-node:hover { background: var(--surface); border-color: var(--line-strong); }
.relationship-node[aria-pressed=true], .relationship-target { border-color: var(--accent); box-shadow: 0 0 0 2px var(--tint); }
.relationship-target { outline: 2px dashed var(--accent); outline-offset: 3px; }
.relationship-node-identity, .relationship-node-tags { display: flex; align-items: center; gap: 8px; min-width: 0; }
.relationship-node-title { display: grid; min-width: 0; gap: 1px; }
.relationship-node-tags { flex-wrap: wrap; gap: 4px; }
.relationship-symbol { display: grid; place-items: center; flex: none; width: 28px; height: 28px; border-radius: 7px; background: var(--subtle); color: var(--secondary); font-size: 0.813rem; font-weight: 700; }
.relationship-node[data-kind=account] .relationship-symbol { background: var(--owner-bg); color: var(--owner); }
.relationship-node[data-kind=host] .relationship-symbol, .relationship-node[data-kind=bot] .relationship-symbol { background: var(--tint); color: var(--accent-text); }
.relationship-node strong { font-size: 0.844rem; line-height: 1.3; overflow-wrap: anywhere; }
.relationship-node small, .relationship-kind { color: var(--muted); font-size: 0.775rem; font-weight: 500; }
.relationship-empty { margin: 0; padding: 12px; color: var(--muted); border: 1px dashed var(--line-strong); border-radius: var(--radius-md); text-align: center; background: var(--surface); font-size: 0.775rem; }
#relationship-wires { position: absolute; inset: 0 auto auto 0; pointer-events: none; }
.relationship-footer { justify-content: space-between; padding: 9px 16px; border-top: 1px solid var(--line); background: var(--surface); }
.relationship-legend { display: flex; flex-wrap: wrap; gap: 5px 14px; color: var(--muted); font-size: 0.775rem; }
.relationship-legend span { display: inline-flex; gap: 5px; align-items: center; }
.relationship-legend span::before { content: ''; width: 13px; border-top: 2px solid var(--muted); }
.relationship-legend .legend-owner::before { border-color: var(--owner); }
.relationship-legend .legend-access::before { border-color: var(--accent); }
.relationship-legend .legend-pending::before { border-color: var(--warn); border-top-style: dashed; }
.relationship-trays { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 14px; padding: 9px 16px; background: var(--subtle); border-bottom: 1px solid var(--line); }
.relationship-tray-bar { font-size: 0.781rem; }
.relationship-tray { min-width: 0; }
.relationship-tray h2 { color: var(--muted); font-size: 0.775rem; margin: 0 0 4px; }
.relationship-tray > div { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.relationship-source, .relationship-ghost { text-align: left; border-color: var(--line-strong); border-style: dashed; border-radius: var(--radius-md); padding: 4px 10px; min-height: 32px; background: var(--surface); font-size: 0.781rem; cursor: grab; touch-action: none; user-select: none; }
.relationship-source:hover { border-style: solid; border-color: var(--accent); color: var(--accent-text); }
.relationship-source::before { content: '＋'; color: var(--muted); margin-right: 4px; }
.relationship-ghost { position: fixed; z-index: 30; inset: 0 auto auto 0; pointer-events: none; border-style: solid; border-color: var(--accent); box-shadow: var(--shadow-sm); }
.relationship-inspector { padding: 16px 18px; min-width: 0; border-left: 1px solid var(--line); background: var(--surface); }
.relationship-inspector h2 { margin: 2px 0 10px; font-size: 1.125rem; }
.relationship-inspector h3 { margin-block: 14px 6px; font-size: 0.813rem; }
.relationship-inspector dl { grid-template-columns: minmax(68px, 34%) minmax(0, 1fr); gap: 5px 8px; font-size: 0.813rem; }
.relationship-inspector a, .relationship-inspector p, .relationship-inspector summary { font-size: 0.813rem; }
.relationship-more { display: inline-block; margin-top: 12px; font-weight: 550; }
.relationship-route, .relationship-confirm, .relationship-review-box, .relationship-sync { margin-block: 10px; padding: 11px 12px; border: 1px solid var(--line); border-radius: var(--radius-md); background: var(--subtle); }
.relationship-confirm { border-color: var(--tint-line); background: var(--tint); }
.relationship-sync { background: var(--warn-bg); border-color: var(--warn-line); color: var(--warn); }
.relationship-sync a { display: inline-block; }
.relationship-confirm h3, .relationship-review-box h3 { margin-top: 0; }
.relationship-route .pill { margin-inline-start: 5px; white-space: normal; }
.relationship-route button { display: block; font-size: 0.775rem; padding: 3px 0; min-height: 30px; }
.relationship-access-row { border-bottom: 1px solid var(--hairline); padding: 8px 0; font-size: 0.813rem; }
.relationship-access-link { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.relationship .pill { padding: 2px 7px; font-size: 0.775rem; white-space: normal; }
.relationship .relation-owner { background: var(--owner-bg); color: var(--owner); }
.relationship .relation-access { background: var(--ok-bg); color: var(--ok); }
.relationship .relation-pending { background: var(--warn-bg); color: var(--warn); }
.relationship .relation-blocked { background: var(--subtle); color: var(--muted); }
.relationship-item { margin: 4px 0; background: var(--surface); border-color: var(--line); text-align: left; width: 100%; padding: 7px 10px; min-height: 36px; font-size: 0.813rem; }
.relationship-form { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin: 8px 0 0; }
.relationship-form button { min-height: 32px; padding: 4px 10px; font-size: 0.781rem; }
.relationship-create { border-top: 1px solid var(--line); padding: 10px 16px; font-size: 0.813rem; background: var(--surface); }
.relationship-create p { color: var(--muted); }

/* Toast */
.toast { position: fixed; bottom: 20px; left: 50%; transform: translateX(-50%) translateY(14px); z-index: 60; padding: 9px 16px; border-radius: 999px; background: var(--ink); color: var(--surface); font-size: 0.813rem; font-weight: 500; box-shadow: var(--shadow-lg); opacity: 0; pointer-events: none; transition: opacity .18s, transform .18s; }
.toast.show { opacity: 1; transform: translateX(-50%) translateY(0); }

/* Redesigned Console Primitives */
.nav-badge { margin-inline-start: auto; padding: 1px 7px; border-radius: 999px; font-size: 0.775rem; font-weight: 700; background: var(--warn-bg); color: var(--warn); font-variant-numeric: tabular-nums; }
.entity-hero { padding: 18px 20px; border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); box-shadow: var(--shadow-xs); margin-bottom: 16px; }
.entity-hero-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px 16px; }
.entity-hero-id { display: flex; align-items: center; gap: 14px; min-width: 0; }
.entity-avatar { display: grid; place-items: center; flex: none; width: 46px; height: 46px; border-radius: 12px; background: var(--tint); border: 1px solid var(--tint-line); color: var(--accent-text); font-weight: 700; font-size: 1.125rem; }
.entity-hero h1, .entity-hero h2 { margin: 0; font-size: 1.25rem; }
.entity-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; margin-top: 4px; color: var(--muted); font-size: 0.781rem; }
.compact-rename { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--hairline); }
.compact-rename > summary { font-size: 0.781rem; color: var(--secondary); font-weight: 600; display: inline-flex; align-items: center; gap: 5px; list-style: none; padding: 4px 10px; border-radius: var(--radius-md); border: 1px solid var(--line); background: var(--subtle); }
.compact-rename > summary::-webkit-details-marker { display: none; }
.compact-rename > summary:hover { color: var(--ink); border-color: var(--line-strong); }
.compact-rename[open] > summary { margin-bottom: 10px; }
.compact-rename:target { border-color: var(--accent); }
.tab-panels > [data-tab-panel][hidden] { display: none !important; }
.bot-catalog .tab-count { padding: 0; font-size: 0.775rem; background: none; }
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
.bot-catalog details[open] > summary { margin-bottom: 6px; }
.tab-count { font-size: 0.775rem; padding: 1px 6px; border-radius: 999px; background: var(--subtle); color: var(--muted); font-variant-numeric: tabular-nums; }
.diag-strip { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); gap: 8px; margin-block: 12px; }
.diag-item { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 11px; border-radius: var(--radius-md); border: 1px solid var(--line); background: var(--subtle); font-size: 0.781rem; }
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
.wizard-step { display: flex; align-items: center; gap: 8px; font-size: 0.781rem; font-weight: 600; color: var(--muted); }
.wizard-step-num { display: grid; place-items: center; width: 24px; height: 24px; flex: none; border-radius: 50%; border: 1px solid var(--line-strong); background: var(--subtle); font-size: 0.775rem; }
.wizard-step.done { color: var(--ok); }
.wizard-step.done .wizard-step-num { background: var(--ok-bg); border-color: var(--ok); color: var(--ok); }
.wizard-step.current { color: var(--accent-text); }
.wizard-step.current .wizard-step-num { background: var(--tint); border-color: var(--accent); color: var(--accent-text); }
.onboarding-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); gap: 10px; margin-top: 10px; }
.onboarding-step { padding: 12px 14px; border: 1px solid var(--line); border-radius: var(--radius-md); background: var(--subtle); }
.onboarding-step strong { display: block; margin-top: 4px; font-size: 0.844rem; }
.onboarding-step p { margin: 4px 0 0; font-size: 0.781rem; color: var(--muted); }
.nas-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr)); gap: 16px; margin-top: 14px; }
.nas-col { padding: 14px; border: 1px solid var(--line); border-radius: var(--radius-md); background: var(--surface); }
.nas-col h3 { margin: 0 0 4px; }
.nas-col > p { margin: 0 0 12px; font-size: 0.781rem; }
@keyframes cetusPulse { 0%, 100% { opacity: 1; } 50% { opacity: .45; } }
.pill.syncing { background: var(--warn-bg); color: var(--warn); animation: cetusPulse 1.2s ease-in-out infinite; }
.notice.is-syncing { background: var(--warn-bg); border-color: var(--warn-line); color: var(--warn); }
.drawer-header-meta { margin: 4px 0 10px; color: var(--muted); font-size: 0.781rem; }
.artifact-builder { display: grid; gap: 10px; padding: 12px; border: 1px solid var(--line); border-radius: var(--radius-md); background: var(--subtle); margin-block: 8px; }
.audit-entry-title { font-weight: 600; color: var(--ink); }

/* Account Bot Policy & UTC Usage */
.bot-fieldset { border: 1px solid var(--line); border-radius: var(--radius-md); padding: 12px 14px; margin: 14px 0; background: var(--surface); }
.bot-fieldset legend { padding: 0 6px; font-weight: 650; font-size: 0.844rem; color: var(--ink); }
.check-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 230px), 1fr)); gap: 8px; margin-top: 8px; }
.check-card { display: flex; align-items: flex-start; gap: 9px; padding: 9px 11px; border: 1px solid var(--line); border-radius: var(--radius-md); background: var(--subtle); cursor: pointer; font-weight: 500; }
.check-card:hover { border-color: var(--line-strong); }
.check-card:has(input:checked) { border-color: var(--accent); background: var(--tint); }
.check-card input[type=checkbox] { margin-top: 3px; flex: none; accent-color: var(--accent); }
.check-card-body { min-width: 0; display: grid; gap: 2px; }
.check-card-body strong { font-size: 0.813rem; font-weight: 600; color: var(--ink); overflow-wrap: anywhere; }
.check-card-body small { font-size: 0.775rem; color: var(--muted); font-weight: 400; }
.usage-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 165px), 1fr)); gap: 10px; margin-block: 12px; }
.usage-card { padding: 10px 12px; border: 1px solid var(--line); border-radius: var(--radius-md); background: var(--subtle); display: grid; gap: 5px; }
.usage-card strong { font-size: 0.938rem; font-variant-numeric: tabular-nums; color: var(--ink); }
.usage-card span { font-size: 0.775rem; color: var(--muted); }
.quota-progress { width: 100%; height: 6px; border: 0; border-radius: 999px; background: var(--line); accent-color: var(--accent); overflow: hidden; }
.quota-progress.is-warn { accent-color: var(--warn); }
.quota-progress.is-full { accent-color: var(--danger); }
.bot-model-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; }

/* Trust */
.trust-dashboard > .cards { align-items: stretch; }
.trust-health { --tone: var(--ok); display: flex; flex-wrap: wrap; gap: 16px 32px; align-items: center; justify-content: space-between; }
.trust-health.pending { --tone: var(--warn); }
.trust-health.off, .trust-health .error { --tone: var(--danger); color: var(--danger); }
.trust-health > div:first-child { display: flex; align-items: center; gap: 12px; color: var(--tone); }
.trust-health h3 { margin: 0; color: inherit; font-size: 1.125rem; }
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
.trust-revoke summary::after { content: '展开'; font-size: 0.775rem; }
.trust-revoke[open] summary::after { content: '收起'; }
/* Common navigation and keyboard access */
.side { padding: 2px; gap: .7rem; scrollbar-width: thin; }
.sidebar .side a { min-height: 36px; padding-block: 5px; }
.sidebar .nav-group { gap: 1px; }
.side a { color: var(--ink); }
.side .icon { color: var(--muted); }
.side [aria-current] .icon { color: currentColor; }
.side a:focus-visible, .frame:focus-visible, .table-card :focus-visible { outline-offset: -2px; }
.brand { max-width: 100%; }
.brand small { font-size: .7rem; text-transform: uppercase; }
.avatar { border: none; border-radius: 50%; }
.top button, .top-right button { min-width: 44px; display: inline-flex; align-items: center; justify-content: center; gap: .45rem; color: var(--muted); padding: 6px 9px; }
.top .mobile-nav-btn { display: none; }
#console-jump-open { border: 1px solid var(--line); min-width: 12rem; background: var(--subtle); justify-content: flex-start; }
#console-jump-open kbd { margin-inline-start: auto; background: var(--surface); }
.top-right button[aria-pressed=true] { background: var(--tint); color: var(--accent-text); }
#console-theme-toggle[aria-pressed=false] svg:nth-child(2), #console-theme-toggle[aria-pressed=true] svg:first-child { display: none; }
kbd { font: .75rem/1.25 var(--font-mono); border-radius: 4px; padding-inline: 5px; border: 1px solid var(--line); }
.top nav { border-inline-start: 1px solid var(--line); padding-inline-start: 1rem; }
.tabs { display: flex; gap: 0 1.35rem; align-items: stretch; flex-wrap: wrap; border-bottom: 1px solid var(--line-strong); margin: 1rem 0 1.15rem; }
.tabs a, .tabs button[role=tab] { display: inline-flex; padding: .5rem 0; align-items: center; border: 0; gap: .25rem; border-radius: 0; border-bottom: 2px solid transparent; color: var(--muted); background: transparent; min-height: 44px; font-size: .875rem; font-weight: 500; }
.tabs :is(a:hover,button[role=tab]:hover,[aria-current],button[role=tab][aria-selected=true]) { text-decoration: none; color: var(--accent-text); border-bottom-color: currentColor; }
.tabs :is([aria-current],button[role=tab][aria-selected=true]) { font-weight: 650; }
[role=tabpanel]:focus-visible { outline-offset: 3px; }
.tab-count { background: none; padding: 0; }
.nav-drawer[open] { display: flex; flex-direction: column; }
.nav-drawer .side { flex: 1; }
.auth { width: min(100%, 28rem); margin: 0 auto; padding: clamp(32px, 12vh, 9rem) 1rem 2rem; }
.auth main { background: var(--surface); padding: clamp(1rem, 4vw, 1.7rem); border: 1px solid var(--line); border-radius: var(--radius); box-shadow: var(--shadow-sm); }
.auth .auth-brand { display: flex; justify-content: center; }
.auth ul, .auth .top-right { justify-content: space-between; }
.auth .top-right { justify-content: center; margin-top: 1rem; }
.auth input { width: 100%; }
.auth form p { margin-block: 1rem; }
.auth [role=alert] { margin-bottom: 1rem; }
.enhanced #create-account { display: none; }
.personal-links { display: grid; gap: 1rem; }
.personal-links > section { margin: 0; }
.cards, .detail-grid, .two { gap: 1.1rem; }
.two, .checks { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .5rem 1.1rem; align-items: start; }
.checks { grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr)); }
.checks label { font-weight: 500; }
.notice, [role=alert] { border: 0; border-inline-start: 3px solid var(--accent-text); }
.notice.is-syncing { border-inline-start-color: var(--warn); }
[role=alert] { border-inline-start-color: var(--danger); }
.pill { max-width: 100%; padding: .12rem .5rem; }
button[aria-disabled=true] { cursor: progress; }
.inbox-list, .perm-list { gap: 0; }
.inbox-row, .perm-row { border: 0; border-radius: 0; background: none; padding: .8rem 0; }
.inbox-row + .inbox-row, .perm-row + .perm-row { border-top: 1px solid var(--line); }
.inbox-row > .icon { padding: .45rem; height: 2rem; width: 2rem; background: var(--tint); color: var(--accent-text); border-radius: 8px; }
.inbox-info { min-width: min(100%, 170px); }
.stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 9rem), 1fr)); padding: 1rem 0; border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); margin-block: 1rem; row-gap: 1rem; }
.stat { color: var(--muted); display: grid; gap: .22rem; padding: .3rem 1.4rem; font-size: .8rem; }
.stat + .stat { border-left: 1px solid var(--line); }
.stat .icon { color: var(--accent-text); }
.stat strong { font-size: 1.75rem; color: var(--ink); line-height: 1.3; }
.stat.is-alert strong { color: var(--warn); }
.bot-catalog .entity-hero-row { color: var(--muted); font-size: .85rem; }
.bot-catalog td small { font-size: .79rem; }
.bot-catalog .table-heading:has(.table-tools:not([hidden])) h3 { position: absolute; clip-path: inset(50%); height: 1px; width: 1px; overflow: hidden; }
.bot-catalog .table-tools { width: 100%; }
.bot-catalog [data-bot-scope] { width: min(100%, 18rem); }
.bot-catalog td:has(.muted + .muted) > .muted { display: block; }
#trust-revoke-kid { max-width: 100%; }
.bot-catalog .table-tools [role=status] { margin-inline-start: auto; }
.table-tools .search-field { max-width: 100%; }
.frame, .scroll { max-width: 100%; overflow: auto; border-top: 1px solid var(--line); }
.frame { max-height: max(28rem, 70vh); }
.frame td, .frame th { overflow-wrap: anywhere; }
.frame td .actions { gap: .4rem .75rem; }
.frame button, .frame .button { white-space: normal; padding-inline: .63rem; }
.frame .stackable { table-layout: fixed; }
.frame :is(code,time,details,summary,small) { white-space: normal; }
.frame .identifier { margin-top: .25rem; }
td a { font-weight: 550; }
th { padding-block: .6rem; }
tr:focus-within { background: var(--hover); }
/* The table follows its own width, including inside drawers, split panes and enlarged type. */
:is(.frame,.scroll,.table-card,main,dialog) { container-type: inline-size; }
@container (max-width: 47rem) {
  .frame { max-height: none; }
  .stackable, .stackable tbody, .stackable tr:not([hidden]) { display: block; }
  .stackable thead { position: absolute; clip-path: inset(50%); width: 1px; height: 1px; overflow: hidden; }
  .stackable tr { padding: .85rem 1rem; border-bottom: 1px solid var(--line); }
  .stackable tr:last-child { border-bottom: 0; }
  .stackable td { display: flow-root; position: relative; border: none; padding: .22rem 0 .22rem 6.4rem; min-height: 1.8rem; overflow-wrap: anywhere; }
  .stackable td::before { content: attr(data-label); float: left; margin-left: -6.4rem; width: 5.9rem; color: var(--muted); font-size: .79rem; }
  .stackable td:first-child { padding: .3rem 0 .4rem; font-size: .95rem; font-weight: 600; }
  .stackable td:first-child::before { content: none; }
  .frame :is(th,td) { max-width: 100%; }
  .stackable td:has(.danger-fold[open]) { padding-left: 0; }
  .stackable td:has(.danger-fold[open])::before { content: none; }
  .table-tools, .table-tools label.search-field { flex: 1 1 11rem; }
  .search-field input[type=search] { width: 100%; }
}
@container (max-width: 42rem) {
  .tabs { gap: 0 .9rem; margin: .55rem 0 .9rem; }
  .tabs :is(a,button[role=tab]) { font-size: .845rem; }
  .detail-grid, .cards, .two, .edit-grid, .card-grid, .onboarding-steps { grid-template-columns: minmax(0,1fr); }
  .trust-health { flex-direction: column; align-items: stretch; }
  .stats { grid-template-columns: repeat(2,minmax(0,1fr)); }
  .stat { padding: .25rem 1rem; }
  .stat:nth-child(odd) { border-left: 0; }
  .page-heading { margin-bottom: .85rem; }
  h1 { font-size: 1.3rem; }
  dl { grid-template-columns: minmax(0, 32%) minmax(0, 1fr); gap: .45rem .65rem; }
  .two { gap: 0; }
}
@container (max-width: 18.5rem) {
  .stackable td { padding-inline-start: 0; }
  .stackable td::before { display: block; width: auto; margin: 0; float: none; }
  dl, .stats { grid-template-columns: minmax(0, 1fr); }
  .stat { border: 0; }
  .stackable tr { padding-inline: .7rem; }
}
dialog { --gutter: 1.25rem; color: var(--ink); background: var(--surface); overflow: auto; overscroll-behavior: contain; border: 1px solid var(--line); box-shadow: var(--shadow-lg); padding: var(--gutter); max-width: 100%; scroll-padding-block: 5rem; }
dialog::backdrop { background: rgb(18 29 50 / 32%); }
dialog:not(.compact-dialog,.nav-drawer) { position: fixed; inset: 0 0 0 auto; margin: 0; width: min(35rem, 100%); height: 100%; max-height: 100dvh; border: 0; }
dialog:is(.drawer-wide,#skill-detail,#preview) { width: min(48rem, 100%); }
dialog .drawer-head, dialog .drawer-actions { display: flex; flex-wrap: wrap; justify-content: space-between; gap: .6rem; align-items: center; margin-inline: calc(-1 * var(--gutter)); padding: .8rem var(--gutter); background: var(--surface); z-index: 2; }
dialog .drawer-head { margin-top: calc(-1 * var(--gutter)); margin-bottom: 1rem; border-bottom: 1px solid var(--line); }
dialog .drawer-head h2 { margin: 0; font-size: 1.1rem; }
dialog .drawer-actions { margin-bottom: calc(-1 * var(--gutter)); justify-content: flex-end; border-top: 1px solid var(--line); }
dialog label { margin-top: .6rem; }
dialog .checks label { margin-top: .22rem; }
dialog :is(input:not([type=checkbox],[type=radio]),select,textarea) { width: 100%; }
dialog ul { list-style: none; padding-inline: 0; }
dialog .split { flex-wrap: wrap; }
.compact-dialog { width: min(30rem, 94%); max-height: min(88dvh, 38rem); border-radius: var(--radius); }
.compact-dialog .actions { justify-content: flex-end; margin-top: 1.25rem; }
#confirm-impact { white-space: pre-line; }
#console-jump .side { margin-top: .7rem; gap: .25rem; }
@media (min-height: 36rem) {
  dialog .drawer-head { position: sticky; top: calc(-1 * var(--gutter)); }
  dialog .drawer-actions { position: sticky; bottom: calc(-1 * var(--gutter)); }
}
@container viewport (min-width: 69rem) {
  .overview-queue { grid-template-columns: minmax(0,1.6fr) minmax(0,1fr); }
}
@container viewport (max-width: 67rem) {
  .enhanced .sidebar { display: none; }
  .top .mobile-nav-btn { display: inline-flex; border: 0; color: var(--muted); }
  .shell { margin-left: 0; }
  :root:not(.enhanced) .sidebar { position: static; width: 100%; height: auto; }
  :root:not(.enhanced) .side { flex-direction: row; flex-wrap: wrap; }
  main { padding: 1.25rem 2.4vw 2.5rem; }
  .relationship-work { grid-template-columns: minmax(0, 1fr); }
  .relationship-inspector { border-top: 1px solid var(--line); border-left: 0; }
}
@container viewport (max-width: 42rem) {
  .top { padding: 7px 2.4vw; }
  #console-jump-open { min-width: 44px; border-color: transparent; background: transparent; justify-content: center; }
  .top-left, .top-right { gap: 0; }
  .top nav, #console-jump-open kbd { display: none; }
  main { padding: 1.15rem 3.25vw 2.5rem; }
  .relationship-bar label { flex-basis: 100%; }
  .nav-drawer-head { flex-wrap: wrap; }
  dialog { --gutter: min(1rem, 4vw); }
  .side a, button, .button, input:not([type=hidden],[type=checkbox],[type=radio]), select, textarea, summary, .checks label, .check-card, details.danger-fold > summary { min-height: 44px; }
  summary { align-content: center; }
  .actions a:not(.button), .frame td > a, .checks label { display: inline-flex; align-items: center; min-height: 44px; }
  .checks label { display: block; align-content: center; }
  .bot-catalog .identifier summary { min-height: 32px; }
  .frame :is(.button, button) { min-height: 44px; }
}
@container viewport (max-width: 22rem) {
  #console-jump-open span, #console-theme-toggle span { display: none; }
  .top button, .top-right button { padding: 3px; }
  .top { gap: 0; }
}
@media (max-height: 32rem) { .top { position: static; } }
@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation: none !important; transition: none !important; } }
@media (forced-colors: active) { :is(a,button)[aria-current], [aria-selected=true] { outline: 2px solid currentColor; } }
@media print { .sidebar, .top, .skip { display: none; } .shell { margin:0; } .frame { max-height:none; } tr { break-inside:avoid; } }
`;

export const CONSOLE_STYLE_SOURCE = `'sha256-${createHash('sha256').update(CONSOLE_STYLE).digest('base64')}'`;
