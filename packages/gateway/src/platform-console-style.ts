import { createHash } from 'node:crypto';

// Only these static bytes are authorized by the console's style-src policy.
export const CONSOLE_STYLE = `
:root {
  color-scheme: light; font: 15px/1.6 'Segoe UI','Microsoft YaHei',system-ui,sans-serif;
  --ink: #162f3d; --muted: #526b76; --canvas: #f1f7f8; --surface: #fff;
  --line: #d7e6e9; --accent: #0b6569; --accent-dark: #094e54; --tint: #dff3ee;
  --radius: 17px; --sidebar: 232px; color: var(--ink); background: var(--canvas);
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body { margin: 0; }
img { display: block; max-width: 100%; }
a { color: var(--accent); text-underline-offset: 3px; }
a:hover { color: var(--accent-dark); }
:focus-visible { outline: 3px solid #087a86; outline-offset: 3px; }
.skip { position: fixed; top: .5rem; left: 1rem; z-index: 4; background: white; padding: .7rem; clip-path: inset(50%); }
.skip:focus { clip-path: none; }
.icon { flex: none; vertical-align: middle; }
.sidebar { position: fixed; inset: 0 auto 0 0; width: var(--sidebar); overflow: auto; display: flex; flex-direction: column; padding: 23px 15px 15px; background: #0d2835; color: #d5e9eb; }
.brand,.person,.side a { display: flex; align-items: center; gap: 12px; color: inherit; text-decoration: none; }
.brand { width: max-content; padding: 2px 9px; font-size: 26px; line-height: 1.04; letter-spacing: -.035em; font-weight: 750; }
.brand small { display: block; margin-top: 5px; font-size: 10px; letter-spacing: .19em; color: inherit; }
.mark { width: 48px; height: 48px; flex: none; object-fit: contain; border-radius: 14px; background: #d5efed; }
.sidebar .brand { color: #fff; }
.side { margin-top: 32px; display: grid; gap: 4px; }
.side a { min-height: 46px; padding: 10px 13px; border: 1px solid transparent; border-radius: 11px; white-space: nowrap; }
.side a:hover,.person:hover { background: #1d3e49; color: white; }
.side a:is([aria-current],.selected) { background: #204a52; border-color: #3c6a6e; color: #f0fffd; font-weight: 650; }
.side .icon { color: #a9d4d2; }
.person { margin-top: auto; padding: 10px; border: 1px solid #38545d; border-radius: 13px; overflow-wrap: anywhere; }
.person-name { flex: 1; min-width: 0; }
.person small { display: block; color: #a9c5cb; }
.avatar { display: grid; place-items: center; flex: none; width: 36px; height: 36px; border-radius: 12px; background: #d5efed; color: #134b52; font-weight: 750; }
.shell { margin-left: var(--sidebar); }
.top { padding: 15px clamp(20px,4vw,56px); border-bottom: 1px solid var(--line); background: #f9fcfc; color: var(--muted); font-size: 13px; }
.top nav { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 13px; }
.top a { text-decoration: none; }
.top a:hover { text-decoration: underline; }
.top [aria-current] { font-weight: 650; color: var(--ink); }
main { max-width: 1500px; margin: auto; min-width: 0; padding: clamp(22px,4vw,45px) clamp(20px,4vw,56px) 50px; overflow-wrap: anywhere; }
.page-heading { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 14px; margin-bottom: 24px; }
.actions,.status-group { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
h1,h2,h3,h4 { line-height: 1.28; }
h1 { margin: 0; font-size: clamp(28px,3.3vw,44px); letter-spacing: -.04em; }
h2 { margin: 0 0 16px; font-size: 21px; letter-spacing: -.02em; }
h3 { margin: 0 0 12px; font-size: 16px; }
p { margin-block: 10px; }
section,.panel,main > form,main > .scroll { margin-block: 18px; }
main section,.panel,main > form,main > dl { border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); padding: clamp(14px,2.1vw,25px); }
main section > :last-child,.panel > :last-child { margin-bottom: 0; }
small,.muted,dt { color: var(--muted); }
.tabs { display: flex; flex-wrap: wrap; gap: 4px 10px; margin: 0 0 20px; padding: 5px; background: #e6f0f2; border: 1px solid var(--line); border-radius: 12px; }
.tabs a { padding: 7px 13px; border-radius: 8px; color: var(--muted); text-decoration: none; }
.tabs a:hover { color: var(--ink); background: #f0f7f7; }
.tabs [aria-current] { background: white; color: var(--accent-dark); font-weight: 700; box-shadow: 0 1px 4px #142e3920; }
.table-card,.scroll { border: 1px solid var(--line); border-radius: 13px; background: white; }
.table-heading { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px 20px; padding: 13px 16px; }
.table-heading h3 { margin: 0; }
.table-tools { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; }
.table-tools label { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 9px; font-size: 13px; color: var(--muted); }
.table-tools [role=status] { color: var(--muted); font-size: 12px; }
.search-field { display: flex; align-items: center; position: relative; }
.search-field .icon { position: absolute; inset-inline-start: 9px; width: 16px; color: var(--muted); pointer-events: none; }
.search-field input[type=search] { width: min(16rem,100%); margin: 0; min-height: 35px; padding-inline-start: 32px; }
.frame,.scroll { overflow: auto; max-height: 68vh; }
.frame { border-block-start: 1px solid var(--line); border-radius: 0 0 12px 12px; }
table { width: 100%; border-spacing: 0; font-size: 14px; }
caption { text-align: start; font-weight: 700; padding: 12px 14px; }
th,td { text-align: start; vertical-align: middle; padding: 12px 14px; border-bottom: 1px solid var(--line); }
th { font-weight: 650; font-size: 13px; color: #3f5d68; white-space: nowrap; }
thead { position: sticky; top: 0; background: #eaf3f4; z-index: 1; }
tbody tr:hover { background: #f4faf9; }
tr:last-child td { border: 0; }
td small { display: block; margin-top: 3px; }
td:first-child { min-width: 9.5rem; }
.frame td { overflow-wrap: normal; }
.frame td time { white-space: nowrap; }
.entity { font-weight: 700; text-decoration: none; overflow-wrap: anywhere; }
.entity:hover { text-decoration: underline; }
.identifier { display: block; color: var(--muted); font-size: 12px; }
.operation-meta { display: block; margin-block-start: 4px; color: var(--muted); }
.empty { padding: 15px 17px; border: 1px dashed #c9dfe1; border-radius: 12px; background: #f6fafa; color: var(--muted); }
.empty strong { color: var(--ink); }
.empty p { margin: 3px 0 0; }
.filter-empty { margin: 12px; }
main ul { list-style: none; padding: 0; }
main li { padding: 10px 0; border-bottom: 1px solid var(--line); }
main li:last-child { border-bottom: 0; }
dl { display: grid; grid-template-columns: minmax(7rem,11rem) minmax(0,1fr); gap: 8px 16px; margin-block: 12px; }
dd { margin: 0; white-space: pre-wrap; }
code { font: .9em/1.5 ui-monospace,monospace; overflow-wrap: anywhere; }
time { font-variant-numeric: tabular-nums; }
label,form small { display: block; }
form p { margin-block: 10px; }
form label { font-weight: 600; }
button,input,select,textarea,.button { font: inherit; color: inherit; border: 1px solid #a9c4cb; border-radius: 9px; background: white; padding: 7px 12px; max-width: 100%; }
input:not([type=hidden],[type=checkbox],[type=radio]),select,textarea { display: block; margin-block: 5px 9px; min-height: 40px; }
input:not([type=hidden],[type=checkbox],[type=radio]),textarea { width: min(100%,29rem); }
button,.button { min-height: 38px; font-weight: 650; }
button,summary { cursor: pointer; }
button:hover,.button:hover { background: #eaf5f3; color: var(--accent-dark); }
button:disabled { opacity: .65; cursor: wait; }
.button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; text-decoration: none; white-space: nowrap; }
.button .icon { width: 16px; height: 16px; }
.button-quiet { border-color: transparent; background: transparent; color: var(--accent); }
.button-primary,.auth form button,.name-editor button { color: white; background: var(--accent); border-color: var(--accent); }
.button-primary:hover,.auth form button:hover,.name-editor button:hover { color: white; background: var(--accent-dark); }
form { margin-block: 12px; }
.error,[role=alert] { padding: 12px; background: #fff1ed; border-inline-start: 3px solid #aa443b; border-radius: 6px; }
.notice { padding: 10px 14px; border: 1px solid #b5d8d1; border-radius: 10px; background: #e8f6f0; color: #175649; }
.name-editor:target,.panel:target { border-color: #278385; box-shadow: 0 0 0 3px #c4e9e4; }
.name-editor,.panel { scroll-margin-top: 16px; }
.cards,.detail-grid { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,310px),1fr)); gap: 16px; align-items: start; }
.cards > section,.detail-grid > section { margin-block: 0; }
.cards,.detail-grid { margin-block: 18px; }
.edit-grid { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,215px),1fr)); gap: 6px 20px; align-items: end; }
.fragment-notice:not(:target) { display: none; }
.pill { display: inline-flex; align-items: center; gap: 6px; padding: 3px 9px; border-radius: 999px; background: #e9f0f3; color: #405b68; font-size: 12px; font-weight: 650; white-space: nowrap; }
.pill::before { content: ''; width: 6px; height: 6px; flex: none; border-radius: 50%; background: currentColor; }
.pill.active { background: #def3e9; color: #146045; }
.pill.off { background: #fceadf; color: #854019; }
.pill.pending { background: #faf0cf; color: #705213; }
.hero { position: relative; isolation: isolate; display: grid; grid-template-columns: minmax(0,1fr) minmax(150px,31%); gap: 8px; align-items: center; min-height: 230px; overflow: hidden; background: linear-gradient(115deg,#0e3948 6%,#106069 70%,#167b7c); border-radius: 23px; color: #fff; }
.hero::before,.auth-art::before { content: ''; position: absolute; z-index: -1; inset: 0; background: radial-gradient(ellipse at 78% 15%,#72dfcf64,transparent 52%), repeating-radial-gradient(ellipse at 104% 100%,transparent 0 22px,#c4fff019 23px 24px,transparent 25px 38px); pointer-events: none; }
.hero-copy { padding: clamp(20px,4vw,42px); }
.hero h2 { font-size: clamp(24px,3.4vw,39px); margin-bottom: 10px; }
.hero p { color: #d5f3ef; margin: 0 0 20px; }
.hero .button { color: #164d53; border-color: #e4f7f5; background: #e4f7f5; }
.hero .button:hover { background: #fff; }
.hero-mascot { object-fit: contain; width: 100%; height: auto; max-height: 235px; align-self: end; filter: drop-shadow(0 12px 18px #0d2b3a55); }
.stats { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,175px),1fr)); gap: 14px; margin-block: 18px; }
.stat { display: grid; gap: 7px; min-width: 0; padding: 15px 17px; border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); color: var(--ink); text-decoration: none; }
.stat:hover { border-color: #65a8a7; background: #f9fffd; }
.stat .icon { box-sizing: content-box; color: var(--accent); padding: 8px; border-radius: 10px; background: var(--tint); }
.stat strong { font-size: 29px; line-height: 1.1; }
.stat span { color: var(--muted); }
.auth { min-height: 100vh; max-width: 1200px; margin: auto; padding: 24px clamp(16px,5vw,48px) 36px; }
.auth-brand { margin-bottom: clamp(18px,5vw,54px); }
.auth-layout { display: grid; grid-template-columns: minmax(0,1fr) minmax(0,1fr); gap: 16px; }
.auth main { margin: 0; padding: clamp(21px,5vw,56px); background: white; border: 1px solid var(--line); border-radius: 23px; }
.auth form { padding: 0; border: 0; border-radius: 0; }
.auth form button { width: min(100%,29rem); }
.auth ul { display: flex; flex-wrap: wrap; gap: 15px; }
.auth li { border: 0; padding: 0; }
.auth-art { display: grid; place-items: center; position: relative; isolation: isolate; overflow: hidden; border-radius: 23px; min-height: 380px; background: linear-gradient(135deg,#123948,#177779); }
.auth-mascot { width: min(88%,390px); height: auto; filter: drop-shadow(0 12px 24px #0c293950); }
.drawer { position: fixed; inset: 0 0 0 auto; margin: 0; width: min(465px,100%); height: 100%; max-height: 100%; max-width: 100%; border: 0; padding: 28px; color: inherit; background: white; overflow: auto; box-shadow: -8px 0 40px #2534481a; }
.drawer::backdrop { background: #17223655; }
.drawer h2 { margin: 18px 0 4px; font-size: 26px; }
.drawer label { margin-top: 25px; }
.split,.line:not([hidden]) { display: flex; align-items: center; justify-content: space-between; gap: 14px; }
.line { padding: 15px 0; border-bottom: 1px solid var(--line); flex-wrap: wrap; }
.line p { flex: 1; margin: 0; }
.line small { display: block; }
.line form { margin: 0; }
.line > form button { background: var(--accent); color: white; border-color: var(--accent); }
.line summary { color: #923a36; }
.line details[open] { flex-basis: 100%; }
.confirm { padding: 10px; background: #fff5f1; }
.confirm form { display: inline; }
main:has(.relationship) { max-width: 1680px; padding: 22px clamp(16px,2.6vw,40px) 36px; }
main:has(.relationship) .page-heading { margin-bottom: 14px; }
main:has(.relationship) h1 { font-size: 29px; }
.relationship { --graph-gap: clamp(38px,5vw,84px); --line: #e0e6ed; border: 1px solid var(--line); border-radius: 14px; background: #fff; overflow: hidden; box-shadow: 0 6px 22px #15283a0a; }
.relationship-bar,.relationship-footer,.relationship-tray-bar { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 16px; }
.relationship-bar { padding: 10px 15px; border-bottom: 1px solid var(--line); }
#relationship-review { margin-inline-start: auto; font-size: 13px; }
#relationship-review[aria-pressed=true] { background: #e6f3ef; }
#relationship-review-count { color: #8b5613; background: #f9edda; padding: 1px 6px; border-radius: 8px; margin-inline-start: 2px; }
.relationship label { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; color: var(--muted); font-size: 13px; }
.relationship select { margin: 0; min-height: 33px; padding: 4px 9px; max-width: min(18rem,100%); }
.relationship-views { display: flex; gap: 2px; background: #eff2f6; border-radius: 8px; padding: 3px; }
.relationship-views button { min-height: 28px; border: 1px solid transparent; padding: 2px 8px; background: transparent; font-size: 12px; }
.relationship-views [aria-pressed=true] { border-color: #e0e6ec; background: white; color: var(--accent-dark); box-shadow: 0 1px 2px #15283a10; }
.relationship-views output { min-width: 37px; align-self: center; text-align: center; color: var(--muted); font-size: 12px; }
.relationship-work { display: grid; grid-template-columns: minmax(0,1fr) clamp(265px,25%,335px); }
.relationship-main { min-width: 0; }
.relationship-canvas { position: relative; isolation: isolate; max-height: 60vh; overflow: auto; background: #f5f7fb radial-gradient(circle,#d7dfe9 1px,transparent 1.2px) 0 0/20px 20px; }
.relationship-grid { position: relative; min-height: 300px; min-width: calc(438px + var(--graph-gap) + var(--graph-gap)); display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: var(--graph-gap); padding: 18px clamp(14px,2vw,30px) 24px; }
.relationship-column { display: flex; flex-direction: column; min-width: 0; }
.relationship-column h2 { color: #52647a; font-size: 12px; margin: 0 0 16px; }
.relationship-stack { display: flex; flex-direction: column; justify-content: center; flex: 1; gap: 12px; }
.relationship-node { position: relative; z-index: 1; min-width: 0; width: 100%; min-height: 60px; text-align: left; display: grid; gap: 8px; padding: 10px; border-radius: 9px; border-color: #d9e1ea; box-shadow: 0 2px 5px #1426350b; white-space: normal; }
.relationship-node:hover { background: #f9faff; border-color: #a69bcf; }
.relationship-node[aria-pressed=true],.relationship-target { border-color: #7762bf; box-shadow: 0 0 0 2px #e4ddf8; }
.relationship-target { outline: 2px dashed #6c59b2; outline-offset: 4px; }
.relationship-node-identity,.relationship-node-tags { display: flex; align-items: center; gap: 8px; min-width: 0; }
.relationship-node-title { display: grid; min-width: 0; gap: 1px; }
.relationship-node-tags { flex-wrap: wrap; gap: 4px; }
.relationship-symbol { display: grid; place-items: center; flex: none; width: 27px; height: 27px; border-radius: 7px; background: #eaf0f8; color: #486183; font-size: 14px; }
.relationship-node[data-kind=account] .relationship-symbol { background: #eee9fa; color: #654ab7; }
.relationship-node[data-kind=host] .relationship-symbol { background: #e3f3ee; color: #166e5e; }
.relationship-node strong { font-size: 14px; line-height: 1.35; overflow-wrap: anywhere; }
.relationship-node small,.relationship-kind { color: #52647a; font-size: 11px; font-weight: 600; }
.relationship-empty { margin: 0; padding: 10px; color: #53677a; border: 1px dashed #c8d4e1; border-radius: 8px; text-align: center; background: #f9fbfd; font-size: 12px; }
#relationship-wires { position: absolute; inset: 0 auto auto 0; pointer-events: none; }
.relationship-footer { justify-content: space-between; padding: 8px 14px; border-top: 1px solid var(--line); }
.relationship-legend { display: flex; flex-wrap: wrap; gap: 4px 13px; color: #53657a; font-size: 11px; }
.relationship-legend span { display: inline-flex; gap: 5px; align-items: center; }
.relationship-legend span::before { content: ''; width: 12px; border-top: 2px solid #8799af; }
.relationship-legend .legend-owner::before { border-color: #6d56c0; }
.relationship-legend .legend-access::before { border-color: #158470; }
.relationship-legend .legend-pending::before { border-color: #b17925; border-top-style: dashed; }
.relationship-trays { display: flex; align-items: center; flex-wrap: wrap; gap: 7px 16px; padding: 9px 14px; border-bottom: 1px solid var(--line); }
.relationship-tray-bar { font-size: 13px; }
.relationship-tray { min-width: 0; }
.relationship-tray h2 { color: #52647a; font-size: 11px; margin: 0 0 4px; }
.relationship-tray > div { display: flex; align-items: center; flex-wrap: wrap; gap: 5px; }
.relationship-source,.relationship-ghost { text-align: left; border-color: #cfdbe7; border-radius: 7px; padding: 4px 8px; min-height: 30px; background: #f5f8fc; font-size: 12px; cursor: grab; touch-action: none; user-select: none; }
.relationship-source::before { content: '⠿'; color: var(--muted); margin-right: 4px; }
.relationship-ghost { position: fixed; z-index: 9; inset: 0 auto auto 0; pointer-events: none; border: 1px solid #9c8dc7; box-shadow: 0 4px 12px #2423432b; }
.relationship-inspector { padding: 16px; min-width: 0; border-left: 1px solid var(--line); }
.relationship-inspector h2 { margin: 2px 0 8px; font-size: 20px; }
.relationship-inspector h3 { margin-block: 15px 7px; font-size: 13px; }
.relationship-inspector dl { grid-template-columns: minmax(62px,33%) minmax(0,1fr); gap: 4px 8px; font-size: 13px; }
.relationship-inspector a,.relationship-inspector p,.relationship-inspector summary { font-size: 13px; }
.relationship-more { display: inline-block; margin-top: 12px; }
.relationship-route,.relationship-confirm,.relationship-review-box,.relationship-sync { margin-block: 9px; padding: 10px; border: 1px solid var(--line); border-radius: 8px; background: #f7f9fc; }
.relationship-confirm { border-color: #bcdbd1; background: #eef8f4; }
.relationship-sync { background: #fcf8ee; border-color: #ede0c6; color: #635034; }
.relationship-sync a { display: inline-block; }
.relationship-confirm h3,.relationship-review-box h3 { margin-top: 0; }
.relationship-route .pill { margin-inline-start: 5px; white-space: normal; }
.relationship-route button { display: block; font-size: 12px; padding: 3px 0; min-height: 30px; }
.relationship-access-row { border-bottom: 1px solid var(--line); padding: 7px 0; font-size: 13px; }
.relationship-access-link { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.relationship .pill { padding: 2px 6px; font-size: 10px; white-space: normal; }
.relationship .relation-owner { background: #eee9fa; color: #584095; }
.relationship .relation-access { background: #e2f3eb; color: #19644d; }
.relationship .relation-pending { background: #fcf1df; color: #80551d; }
.relationship .relation-blocked { background: #edf1f5; color: #52647a; }
.relationship-item { margin: 4px 0; background: #fff; border-color: var(--line); text-align: left; width: 100%; padding: 6px 9px; min-height: 34px; font-size: 13px; }
.relationship-form { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin: 7px 0 0; }
.relationship-form button { min-height: 32px; padding: 4px 8px; font-size: 12px; }
.relationship-create { border-top: 1px solid var(--line); padding: 8px 14px; font-size: 13px; }
.relationship-create p { color: var(--muted); }
@media (max-width: 1060px) {
  .relationship-work { grid-template-columns: minmax(0,1fr); }
  .relationship-inspector { border-top: 1px solid var(--line); border-left: 0; }
}
@media (max-width: 650px) {
  .relationship-grid { --graph-gap: 32px; }
  .relationship-bar { gap: 8px; }
  .relationship-bar label { flex-basis: 100%; }
}
@media (max-width: 980px) { :root { --sidebar: 192px; } }
@media (max-width: 720px) {
  .sidebar { position: static; width: auto; display: grid; grid-template-columns: minmax(0,1fr) auto; gap: 10px; padding: 12px 14px; }
  .brand { padding: 0; align-self: center; font-size: 22px; }
  .mark { width: 39px; height: 39px; }
  .side { grid-column: 1 / -1; grid-row: 2; margin: 0; display: flex; flex-wrap: wrap; gap: 3px; }
  .side a { min-height: 39px; padding: 6px 8px; gap: 5px; font-size: 13px; }
  .side .icon { width: 16px; height: 16px; }
  .person { margin: 0; padding: 6px; font-size: 12px; }
  .avatar { width: 30px; height: 30px; }
  .person .icon { display: none; }
  .shell { margin: 0; }
  .top { padding-block: 10px; }
  main { padding-inline: 14px; }
  .auth-layout { grid-template-columns: 1fr; }
  .auth-art { display: none; }
  th,td { padding: 10px 12px; }
}
@media (max-width: 470px) {
  .hero { grid-template-columns: minmax(0,1fr) 100px; min-height: 180px; }
  .hero-copy { padding-inline-end: 0; }
  .stats { grid-template-columns: repeat(2,minmax(0,1fr)); }
  dl { grid-template-columns: minmax(5rem,35%) minmax(0,1fr); gap: 7px 10px; }
}
`;

export const CONSOLE_STYLE_SOURCE = `'sha256-${createHash('sha256').update(CONSOLE_STYLE).digest('base64')}'`;
