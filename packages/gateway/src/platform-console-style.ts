import { createHash } from 'node:crypto';

// Only these static bytes are authorized by the console's style-src policy.
export const CONSOLE_STYLE = `
:root { color-scheme:light; font:15px/1.6 Inter,'Segoe UI','Microsoft YaHei',sans-serif; color:#232c39; background:white; }
* { box-sizing:border-box; }
body { margin:0; }
a { color:#294e90; text-underline-offset:3px; }
a:hover { text-decoration:underline; }
:focus-visible { outline:3px solid #426ec6; outline-offset:3px; }
.skip { position:absolute; top:-5rem; left:1rem; z-index:3; background:white; padding:.6rem; }
.skip:focus { top:.5rem; }
.sidebar { position:fixed; inset:0 auto 0 0; width:220px; overflow:auto; display:flex; flex-direction:column; padding:32px 17px 20px; background:#f6f7f9; border-right:1px solid #dfe3ea; }
.brand,.person,.side a { display:flex; align-items:center; gap:13px; color:inherit; text-decoration:none; }
.brand { padding:0 7px 38px; font-size:25px; line-height:1.2; letter-spacing:-1.3px; font-weight:700; }
.brand small { display:block; font-size:11px; letter-spacing:2px; color:#58677e; }
.mark,.avatar { display:grid; place-items:center; flex:none; border-radius:10px; }
.mark { width:38px; height:38px; background:#263d64; color:white; font:bold 24px Georgia,serif; }
.side a { margin:0 0 4px; border-radius:7px; padding:10px 13px; }
.side a:hover,.person:hover { background:#edf0f5; }
.side a:is([aria-current],.selected),.person[aria-current] { background:#e3eafa; color:#264e9a; font-weight:700; }
.side i { min-width:20px; color:#5c6980; font:19px monospace; }
.person { margin-top:auto; padding:18px 8px 0; border-top:1px solid #dce1e8; overflow-wrap:anywhere; }
.person small,td small { display:block; }
.avatar { width:36px; height:36px; background:#e9eef7; color:#385779; font-weight:700; }
.shell { margin-left:220px; }
.top { padding:16px clamp(20px,4vw,60px); border-bottom:1px solid #e5e8ec; color:#58677a; font-size:13px; }
main { max-width:1440px; padding:40px clamp(20px,4vw,60px); margin:auto; min-width:0; overflow-wrap:anywhere; }
h1 { margin:0 0 30px; font-size:clamp(27px,3vw,38px); line-height:1.35; letter-spacing:-1.4px; }
h2 { margin:0 0 12px; font-size:20px; letter-spacing:-.5px; }
h3 { font-size:16px; }
section,search,main > form,main > .scroll { margin-block:22px; }
section + section { border-top:1px solid #e1e5eb; padding-top:24px; }
small,.muted,dt { color:#626e7e; }
.tabs { display:flex; flex-wrap:wrap; gap:20px; margin:0 0 24px; border-bottom:1px solid #dfe3ea; }
.tabs a { padding:8px 2px; color:#58677a; text-decoration:none; }
.tabs [aria-current] { color:#264e9a; font-weight:650; border-bottom:2px solid currentColor; }
.frame,.scroll { overflow:auto; max-height:70vh; border:1px solid #dfe3ea; border-radius:9px; }
table { width:100%; border-spacing:0; font-size:14px; }
caption { text-align:start; font-size:18px; font-weight:650; padding:12px 16px; }
th,td { text-align:start; vertical-align:top; padding:12px 16px; border-bottom:1px solid #e5e8ec; }
thead { position:sticky; inset-block-start:0; background:#f6f7f9; z-index:1; } th { font-weight:600; } tr:last-child td { border:0; }
main ul { list-style:none; padding:0; } main li { padding:10px 0; border-bottom:1px solid #e5e8ec; }
dl { display:grid; grid-template-columns:minmax(6rem,12rem) minmax(0,1fr); gap:6px 20px; }
dd { margin:0; white-space:pre-wrap; } code { font: .9em/1.5 ui-monospace,monospace; overflow-wrap:anywhere; }
label,form small { display:block; } form p { margin-block:10px; } form label { font-weight:550; }
button,input,select,textarea { font:inherit; color:inherit; border:1px solid #b8c2d0; border-radius:7px; background:white; padding:6px 12px; max-width:100%; }
input:not([type=hidden],[type=checkbox],[type=radio]),select,textarea { display:block; margin-block:4px 10px; min-height:38px; }
input:not([type=hidden],[type=checkbox],[type=radio]),textarea { width:min(100%,29rem); }
button,summary { cursor:pointer; } button:hover { background:#f0f4f9; } button:disabled { opacity:.65; cursor:wait; }
form { margin-block:12px; } .error,[role=alert] { padding:12px; background:#fff4f3; border-left:3px solid #b74036; }
.auth main { margin:7vh auto; width:min(100%,32rem); padding:28px; } .auth .brand { padding:0; } .auth .top { display:flex; }
.pill { display:inline-block; padding:2px 9px; border-radius:999px; background:#eef2f8; color:#3f5574; font-size:13px; }
.pill.active { background:#eaf5ef; color:#226547; } .pill.off { background:#fff2dd; color:#865610; }
.drawer { position:fixed; inset:0 0 0 auto; margin:0; width:min(465px,100%); height:100%; max-height:100%; max-width:100%; border:0; padding:28px; color:inherit; background:white; overflow:auto; box-shadow:-8px 0 40px #2534481a; }
.drawer::backdrop { background:#17223644; }
.drawer h2 { margin:18px 0 4px; font-size:26px; }
.drawer label { margin-top:25px; }
.split,.line:not([hidden]) { display:flex; align-items:center; justify-content:space-between; gap:14px; }
.line { padding:15px 0; border-bottom:1px solid #e5e8ef; flex-wrap:wrap; }
.line p { flex:1; margin:0; } .line small { display:block; }
.line form { margin:0; } .line > form button { background:#315da6; color:white; border-color:#315da6; }
.line summary { color:#923a36; } .line details[open] { flex-basis:100%; }
.confirm { padding:10px; background:#fff5f1; } .confirm form { display:inline; }
@media(min-width:651px) and (max-width:850px) {
  .sidebar { width:155px; padding:24px 8px; } .shell { margin-left:155px; } main { padding:27px 18px; } th,td { padding:12px; } }
@media(max-width:650px) {
  .sidebar { position:static; width:auto; padding:12px 16px; border:0; border-bottom:1px solid #dfe3ea; gap:10px; }
  .brand { padding:0; font-size:20px; } .side { display:flex; flex-wrap:wrap; gap:2px; } .side a { margin:0; padding:6px 9px; } .side i { display:none; }
  .person { border:0; padding:0; align-self:start; } .person small { display:inline; margin-left:8px; } .avatar { width:26px; height:26px; }
  .shell { margin:0; } .top { padding-block:10px; } main { padding-block:24px; } dl { grid-template-columns:auto minmax(0,1fr); } }
`;

export const CONSOLE_STYLE_SOURCE = `'sha256-${createHash('sha256').update(CONSOLE_STYLE).digest('base64')}'`;
