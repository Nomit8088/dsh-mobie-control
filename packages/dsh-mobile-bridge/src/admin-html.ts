/**
 * Loopback-only admin HTML pages (docs/shared/protocol.md §14.2, docs/archive/design/security-v1-draft.md §13.3).
 *
 * Three pages share one design system:
 *   - renderPairingHtml      : one-time pairing QR (the P1/P2 acceptance surface)
 *   - renderBindingsHtml     : paired-device list, unbind / device revoke, confirmation
 *   - renderUnauthorizedHtml : 401 page for a missing or wrong admin token
 *
 * ADMIN_CSS owns the Neumorphism tokens and the shared primitives (.card, .btn,
 * .btn-danger, .badge, .toast, .modal-*) so both pages stay pixel-consistent and
 * a palette change is a one-place edit. Each page adds only its own layout rules.
 *
 * Security notes:
 *   - Every admin route is token guarded; the token travels in the page URL
 *     (`?token=`) because a browser address bar cannot send an Authorization
 *     header. The pages never write the token into the DOM as text.
 *   - All server-side interpolations that can contain device-controlled strings
 *     go through escapeHtml(); the JSON bootstrap uses safeJson().
 */

/**
 * Where one rendered page's links and fetches point.
 *
 * The same markup is served from two places: the loopback admin listener
 * (`/admin/*`, gated by a bearer token carried in the URL) and the DSH Web
 * server (`/mobile-bridge/*`, gated by the browser cookie that
 * `ctx.connection.authorizeIndex` already minted). Only the hrefs and the
 * credential differ, so they are injected instead of being branched inside
 * every template.
 */
export interface AdminPageLinks {
  /** HTML page that shows the pairing QR. */
  pairPage: string;
  /** HTML page that lists paired devices. */
  bindingsPage: string;
  /** Endpoint issuing a fresh pairing code (JSON). */
  pairNewJson: string;
  /** Endpoint listing bindings (JSON). */
  bindingsJson: string;
  /** Endpoint accepting a revoke POST (JSON). */
  revoke: string;
  /**
   * Bearer token the page's own fetches send. Absent when the surface
   * authenticates with a cookie, in which case no credential is rendered into
   * the document at all.
   */
  adminToken?: string;
}

/** The historical loopback URLs, token appended exactly as before. */
export function loopbackLinks(token: string): AdminPageLinks {
  const encoded = encodeURIComponent(token);
  return {
    pairPage: "/admin/pair/new?format=html&token=" + encoded,
    bindingsPage: "/admin/bindings?format=html&token=" + encoded,
    pairNewJson: "/admin/pair/new?format=json&token=" + encoded,
    bindingsJson: "/admin/bindings?format=json&token=" + encoded,
    revoke: "/admin/revoke",
    adminToken: token,
  };
}

export interface PairingPageData {
  code: string;
  expiresAt: number;
  pairingUri: string;
  wsUrl: string;
  hostName: string;
  hostId: string;
  tlsFp: string;
  tailnetAddresses: string[];
  currentIp: string;
  /** Admin bearer token; the page needs it for its own fetches. */
  adminToken?: string;
  /** Defaults to {@link loopbackLinks}(adminToken) when omitted. */
  links?: AdminPageLinks;
}

/** Resolve the link table a page renders with, failing loudly on a half-built input. */
function linksOf(data: { links?: AdminPageLinks; adminToken?: string }): AdminPageLinks {
  if (data.links !== undefined) return data.links;
  if (data.adminToken !== undefined) return loopbackLinks(data.adminToken);
  throw new Error("admin page needs either links or an adminToken");
}

/** One row of `GET /admin/bindings` (bridge.ts adminBindings()). */
export interface BindingItem {
  bindingId: string;
  deviceId: string;
  deviceName: string | null;
  platform: string | null;
  role: string;
  authEpoch: number;
  createdAt: number;
  certificateExpiresAt: number;
  revokedAt: number | null;
}

export interface BindingsPageData {
  hostId: string;
  items: BindingItem[];
  adminToken?: string;
  /** Defaults to {@link loopbackLinks}(adminToken) when omitted. */
  links?: AdminPageLinks;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** JSON for an inline <script>; "<" is escaped so data cannot close the tag. */
function safeJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/\u2028|\u2029/g, (c) => (c === "\u2028" ? "\\u2028" : "\\u2029"));
}

/** Shared Neumorphism tokens + primitives used by every admin page. */
const ADMIN_CSS = `
    :root {
      --bg: #e0e5ec;
      --card-bg: #e0e5ec;
      --text: #2d3748;
      --text-muted: #718096;
      --accent: #3182ce;
      --accent-hover: #2b6cb0;
      --danger: #e53e3e;
      --danger-hover: #c53030;
      --shadow-raised: 8px 8px 16px #bebebe, -8px -8px 16px #ffffff;
      --shadow-inset: inset 3px 3px 6px #bebebe, inset -3px -3px 6px #ffffff;
      --shadow-sm: 4px 4px 8px #bebebe, -4px -4px 8px #ffffff;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      background: var(--bg); color: var(--text);
      min-height: 100vh; display: flex; flex-direction: column;
      align-items: center; justify-content: center; padding: 24px 16px;
    }
    .container { width: 100%; max-width: 480px; display: flex; flex-direction: column; gap: 20px; }
    .card {
      background: var(--card-bg); box-shadow: var(--shadow-raised); border-radius: 20px;
      padding: 28px 24px; display: flex; flex-direction: column; align-items: center;
      text-align: center; gap: 18px;
    }
    h1 { font-size: 22px; font-weight: 700; color: var(--text); display: flex; align-items: center; gap: 8px; }
    .subtitle { font-size: 14px; color: var(--text-muted); line-height: 1.5; }
    .btn {
      background: var(--card-bg); box-shadow: var(--shadow-sm); border: none; outline: none;
      border-radius: 10px; padding: 8px 16px; font-size: 14px; font-weight: 600; color: var(--text);
      cursor: pointer; display: inline-flex; align-items: center; gap: 6px; user-select: none;
      text-decoration: none;
    }
    .btn:hover { color: var(--accent); }
    .btn:active { box-shadow: var(--shadow-inset); }
    .btn:disabled { opacity: 0.45; cursor: not-allowed; color: var(--text-muted); }
    .btn-danger { color: var(--danger); }
    .btn-danger:hover { color: var(--danger-hover); }
    .badge {
      display: inline-flex; align-items: center; gap: 4px; font-size: 11px; font-weight: 700;
      padding: 3px 10px; border-radius: 999px; letter-spacing: 0.5px; box-shadow: var(--shadow-inset);
      color: var(--text-muted);
    }
    .badge-active { color: var(--accent); }
    .badge-revoked { color: var(--danger); }
    .toast { position: fixed; bottom: 24px; background: #2d3748; color: #ffffff; padding: 8px 18px; border-radius: 20px; font-size: 13px; opacity: 0; transition: opacity 0.2s ease; pointer-events: none; z-index: 100; }
    .toast.show { opacity: 1; }
    .toast.error { background: var(--danger); }
    .modal-mask {
      position: fixed; inset: 0; background: rgba(45, 55, 72, 0.42); display: flex;
      align-items: center; justify-content: center; padding: 24px 16px; z-index: 200;
    }
    .modal-mask[hidden] { display: none; }
    .modal { width: 100%; max-width: 440px; text-align: left; align-items: stretch; gap: 14px; }
    .modal h2 { font-size: 18px; font-weight: 700; }
    .modal-actions { display: flex; gap: 10px; justify-content: flex-end; margin-top: 4px; }
`;

/** Shared layout modifiers for the management page (top-aligned, wider). */
const BINDINGS_CSS = `
    body.layout-top { justify-content: flex-start; }
    .container.wide { max-width: 760px; }
    .page-nav { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 10px; }
    .page-nav .spacer { flex: 1; }
    .list-card { align-items: stretch; text-align: left; gap: 14px; }
    .list-head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; }
    .list-head h1 { font-size: 20px; }
    .count { font-size: 12px; color: var(--text-muted); }
    .binding {
      width: 100%; background: var(--card-bg); box-shadow: var(--shadow-sm); border-radius: 14px;
      padding: 16px 18px; display: flex; flex-direction: column; gap: 10px;
    }
    .binding.revoked { opacity: 0.72; }
    .binding-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
    .device-name { font-size: 16px; font-weight: 700; display: flex; align-items: center; gap: 8px; min-width: 0; }
    .device-name span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .meta { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 6px 14px; font-size: 12px; color: var(--text-muted); }
    .meta div { display: flex; gap: 6px; min-width: 0; }
    .meta b { color: var(--text); font-weight: 600; white-space: nowrap; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; word-break: break-all; }
    .binding-actions { display: flex; gap: 10px; flex-wrap: wrap; justify-content: flex-end; }
    .empty { display: flex; flex-direction: column; align-items: center; gap: 16px; padding: 12px 0 4px; }
    .empty-icon { font-size: 40px; }
    .footnote { font-size: 12px; color: var(--text-muted); line-height: 1.6; text-align: left; }
    .modal-check { display: flex; align-items: flex-start; gap: 8px; font-size: 13px; color: var(--text); line-height: 1.5; }
    .modal-check input { margin-top: 3px; }
    .modal-input {
      width: 100%; padding: 10px 12px; font-size: 14px; color: var(--text);
      background: var(--card-bg); border: none; box-shadow: var(--shadow-inset); border-radius: 10px; outline: none;
    }
    .modal-hint { font-size: 12px; color: var(--text-muted); }
    .modal-hint.warn { color: var(--danger); font-weight: 600; }
`;

/** Page-local rules for the pairing screen (unchanged visuals from P1/P2). */
const PAIRING_CSS = `
    .page-nav-row { width: 100%; display: flex; justify-content: flex-end; }
    .qr-wrapper {
      background: #ffffff; padding: 16px; border-radius: 16px; box-shadow: var(--shadow-inset);
      display: flex; align-items: center; justify-content: center; width: 252px; height: 252px; margin: 4px 0;
    }
    #qrcode canvas, #qrcode img { display: block; width: 220px !important; height: 220px !important; }
    .code-box {
      width: 100%; background: var(--card-bg); box-shadow: var(--shadow-inset);
      border-radius: 12px; padding: 12px 16px; display: flex; align-items: center; justify-content: space-between;
    }
    .code-text { font-family: monospace; font-size: 24px; font-weight: 700; letter-spacing: 3px; color: var(--accent); }
    .timer-bar-wrap { width: 100%; height: 6px; background: #cbd5e0; border-radius: 3px; overflow: hidden; margin-top: 4px; }
    .timer-bar { height: 100%; background: var(--accent); width: 100%; transition: width 1s linear; }
    .status-text { font-size: 13px; color: var(--text-muted); display: flex; align-items: center; gap: 6px; width: 100%; justify-content: space-between; }
    .ip-picker { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 13px; }
    .ip-picker select { flex: 1; padding: 6px 10px; background: var(--card-bg); border: none; box-shadow: var(--shadow-inset); border-radius: 8px; font-size: 13px; color: var(--text); outline: none; }
    .steps { width: 100%; font-size: 13px; color: var(--text-muted); text-align: left; line-height: 1.8; background: var(--card-bg); box-shadow: var(--shadow-inset); border-radius: 12px; padding: 12px 16px; }
    .steps ol { padding-left: 20px; }
    .steps strong { color: var(--text); }
    details { width: 100%; font-size: 12px; color: var(--text-muted); text-align: left; }
    details summary { cursor: pointer; font-size: 13px; color: var(--text); font-weight: 600; padding: 6px 0; user-select: none; }
    .raw-info { margin-top: 8px; background: #ffffff; padding: 12px; border-radius: 10px; font-family: monospace; font-size: 11px; word-break: break-all; line-height: 1.5; color: #4a5568; }
`;

/** Local confirmation page. Pairing stays closed until this form succeeds. */
export function renderAccountSetupHtml(data: { hostId: string; action: string; message: string }): string {
  const hostId = escapeHtml(data.hostId);
  const action = escapeHtml(data.action);
  const message = escapeHtml(data.message);
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>DSH Mobile · 确认本机账号</title>
  <style>${ADMIN_CSS}</style>
</head>
<body>
  <div class="container">
    <div class="card">
      <h1>确认本机账号</h1>
      <p class="subtitle">${message}</p>
      <p class="mono">hostId ${hostId}</p>
      <form id="setup">
        <label>显示名<br><input name="displayName" required maxlength="80" autocomplete="off"></label>
        <p><button type="submit">确认并创建</button></p>
        <p id="msg" class="subtitle"></p>
      </form>
    </div>
  </div>
  <script>
    document.getElementById("setup").addEventListener("submit", async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const response = await fetch(${safeJson(data.action)}, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          displayName: new FormData(form).get("displayName"),
          hostId: ${safeJson(data.hostId)},
          confirm: true,
        }),
      });
      if (response.ok) location.reload();
      else document.getElementById("msg").textContent = await response.text();
    });
  </script>
</body>
</html>`;
}

/** Minimal 401 page: no data, no token echo, same visual language. */
export function renderUnauthorizedHtml(): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>DSH Mobile · 需要管理凭据</title>
  <style>${ADMIN_CSS}  </style>
</head>
<body>
  <div class="container">
    <div class="card">
      <h1>🔒 需要管理凭据</h1>
      <p class="subtitle">管理接口现在要求 <strong>admin token</strong>。请从终端日志里复制带 token 的地址，<br>或读取本机文件 <span class="mono">$DSH_HOME/mobile-bridge/admin.token</span>。</p>
      <p class="subtitle">命令行示例：<br><span class="mono">curl -H "Authorization: Bearer &lt;token&gt;" http://127.0.0.1:&lt;adminPort&gt;/admin/bindings</span></p>
      <p class="footnote">该接口只监听 loopback；未携带有效 token 的请求一律返回 401。</p>
    </div>
  </div>
</body>
</html>`;
}

/** qrcode.js (davidshimjs, MIT) inlined verbatim so the page works offline. */
const INLINED_QRCODE_JS = "var QRCode;!function(){function a(a){this.mode=c.MODE_8BIT_BYTE,this.data=a,this.parsedData=[];for(var b=[],d=0,e=this.data.length;e>d;d++){var f=this.data.charCodeAt(d);f>65536?(b[0]=240|(1835008&f)>>>18,b[1]=128|(258048&f)>>>12,b[2]=128|(4032&f)>>>6,b[3]=128|63&f):f>2048?(b[0]=224|(61440&f)>>>12,b[1]=128|(4032&f)>>>6,b[2]=128|63&f):f>128?(b[0]=192|(1984&f)>>>6,b[1]=128|63&f):b[0]=f,this.parsedData=this.parsedData.concat(b)}this.parsedData.length!=this.data.length&&(this.parsedData.unshift(191),this.parsedData.unshift(187),this.parsedData.unshift(239))}function b(a,b){this.typeNumber=a,this.errorCorrectLevel=b,this.modules=null,this.moduleCount=0,this.dataCache=null,this.dataList=[]}function i(a,b){if(void 0==a.length)throw new Error(a.length+\"/\"+b);for(var c=0;c<a.length&&0==a[c];)c++;this.num=new Array(a.length-c+b);for(var d=0;d<a.length-c;d++)this.num[d]=a[d+c]}function j(a,b){this.totalCount=a,this.dataCount=b}function k(){this.buffer=[],this.length=0}function m(){return\"undefined\"!=typeof CanvasRenderingContext2D}function n(){var a=!1,b=navigator.userAgent;return/android/i.test(b)&&(a=!0,aMat=b.toString().match(/android ([0-9]\\.[0-9])/i),aMat&&aMat[1]&&(a=parseFloat(aMat[1]))),a}function r(a,b){for(var c=1,e=s(a),f=0,g=l.length;g>=f;f++){var h=0;switch(b){case d.L:h=l[f][0];break;case d.M:h=l[f][1];break;case d.Q:h=l[f][2];break;case d.H:h=l[f][3]}if(h>=e)break;c++}if(c>l.length)throw new Error(\"Too long data\");return c}function s(a){var b=encodeURI(a).toString().replace(/\\%[0-9a-fA-F]{2}/g,\"a\");return b.length+(b.length!=a?3:0)}a.prototype={getLength:function(){return this.parsedData.length},write:function(a){for(var b=0,c=this.parsedData.length;c>b;b++)a.put(this.parsedData[b],8)}},b.prototype={addData:function(b){var c=new a(b);this.dataList.push(c),this.dataCache=null},isDark:function(a,b){if(0>a||this.moduleCount<=a||0>b||this.moduleCount<=b)throw new Error(a+\",\"+b);return this.modules[a][b]},getModuleCount:function(){return this.moduleCount},make:function(){this.makeImpl(!1,this.getBestMaskPattern())},makeImpl:function(a,c){this.moduleCount=4*this.typeNumber+17,this.modules=new Array(this.moduleCount);for(var d=0;d<this.moduleCount;d++){this.modules[d]=new Array(this.moduleCount);for(var e=0;e<this.moduleCount;e++)this.modules[d][e]=null}this.setupPositionProbePattern(0,0),this.setupPositionProbePattern(this.moduleCount-7,0),this.setupPositionProbePattern(0,this.moduleCount-7),this.setupPositionAdjustPattern(),this.setupTimingPattern(),this.setupTypeInfo(a,c),this.typeNumber>=7&&this.setupTypeNumber(a),null==this.dataCache&&(this.dataCache=b.createData(this.typeNumber,this.errorCorrectLevel,this.dataList)),this.mapData(this.dataCache,c)},setupPositionProbePattern:function(a,b){for(var c=-1;7>=c;c++)if(!(-1>=a+c||this.moduleCount<=a+c))for(var d=-1;7>=d;d++)-1>=b+d||this.moduleCount<=b+d||(this.modules[a+c][b+d]=c>=0&&6>=c&&(0==d||6==d)||d>=0&&6>=d&&(0==c||6==c)||c>=2&&4>=c&&d>=2&&4>=d?!0:!1)},getBestMaskPattern:function(){for(var a=0,b=0,c=0;8>c;c++){this.makeImpl(!0,c);var d=f.getLostPoint(this);(0==c||a>d)&&(a=d,b=c)}return b},createMovieClip:function(a,b,c){var d=a.createEmptyMovieClip(b,c),e=1;this.make();for(var f=0;f<this.modules.length;f++)for(var g=f*e,h=0;h<this.modules[f].length;h++){var i=h*e,j=this.modules[f][h];j&&(d.beginFill(0,100),d.moveTo(i,g),d.lineTo(i+e,g),d.lineTo(i+e,g+e),d.lineTo(i,g+e),d.endFill())}return d},setupTimingPattern:function(){for(var a=8;a<this.moduleCount-8;a++)null==this.modules[a][6]&&(this.modules[a][6]=0==a%2);for(var b=8;b<this.moduleCount-8;b++)null==this.modules[6][b]&&(this.modules[6][b]=0==b%2)},setupPositionAdjustPattern:function(){for(var a=f.getPatternPosition(this.typeNumber),b=0;b<a.length;b++)for(var c=0;c<a.length;c++){var d=a[b],e=a[c];if(null==this.modules[d][e])for(var g=-2;2>=g;g++)for(var h=-2;2>=h;h++)this.modules[d+g][e+h]=-2==g||2==g||-2==h||2==h||0==g&&0==h?!0:!1}},setupTypeNumber:function(a){for(var b=f.getBCHTypeNumber(this.typeNumber),c=0;18>c;c++){var d=!a&&1==(1&b>>c);this.modules[Math.floor(c/3)][c%3+this.moduleCount-8-3]=d}for(var c=0;18>c;c++){var d=!a&&1==(1&b>>c);this.modules[c%3+this.moduleCount-8-3][Math.floor(c/3)]=d}},setupTypeInfo:function(a,b){for(var c=this.errorCorrectLevel<<3|b,d=f.getBCHTypeInfo(c),e=0;15>e;e++){var g=!a&&1==(1&d>>e);6>e?this.modules[e][8]=g:8>e?this.modules[e+1][8]=g:this.modules[this.moduleCount-15+e][8]=g}for(var e=0;15>e;e++){var g=!a&&1==(1&d>>e);8>e?this.modules[8][this.moduleCount-e-1]=g:9>e?this.modules[8][15-e-1+1]=g:this.modules[8][15-e-1]=g}this.modules[this.moduleCount-8][8]=!a},mapData:function(a,b){for(var c=-1,d=this.moduleCount-1,e=7,g=0,h=this.moduleCount-1;h>0;h-=2)for(6==h&&h--;;){for(var i=0;2>i;i++)if(null==this.modules[d][h-i]){var j=!1;g<a.length&&(j=1==(1&a[g]>>>e));var k=f.getMask(b,d,h-i);k&&(j=!j),this.modules[d][h-i]=j,e--,-1==e&&(g++,e=7)}if(d+=c,0>d||this.moduleCount<=d){d-=c,c=-c;break}}}},b.PAD0=236,b.PAD1=17,b.createData=function(a,c,d){for(var e=j.getRSBlocks(a,c),g=new k,h=0;h<d.length;h++){var i=d[h];g.put(i.mode,4),g.put(i.getLength(),f.getLengthInBits(i.mode,a)),i.write(g)}for(var l=0,h=0;h<e.length;h++)l+=e[h].dataCount;if(g.getLengthInBits()>8*l)throw new Error(\"code length overflow. (\"+g.getLengthInBits()+\">\"+8*l+\")\");for(g.getLengthInBits()+4<=8*l&&g.put(0,4);0!=g.getLengthInBits()%8;)g.putBit(!1);for(;;){if(g.getLengthInBits()>=8*l)break;if(g.put(b.PAD0,8),g.getLengthInBits()>=8*l)break;g.put(b.PAD1,8)}return b.createBytes(g,e)},b.createBytes=function(a,b){for(var c=0,d=0,e=0,g=new Array(b.length),h=new Array(b.length),j=0;j<b.length;j++){var k=b[j].dataCount,l=b[j].totalCount-k;d=Math.max(d,k),e=Math.max(e,l),g[j]=new Array(k);for(var m=0;m<g[j].length;m++)g[j][m]=255&a.buffer[m+c];c+=k;var n=f.getErrorCorrectPolynomial(l),o=new i(g[j],n.getLength()-1),p=o.mod(n);h[j]=new Array(n.getLength()-1);for(var m=0;m<h[j].length;m++){var q=m+p.getLength()-h[j].length;h[j][m]=q>=0?p.get(q):0}}for(var r=0,m=0;m<b.length;m++)r+=b[m].totalCount;for(var s=new Array(r),t=0,m=0;d>m;m++)for(var j=0;j<b.length;j++)m<g[j].length&&(s[t++]=g[j][m]);for(var m=0;e>m;m++)for(var j=0;j<b.length;j++)m<h[j].length&&(s[t++]=h[j][m]);return s};for(var c={MODE_NUMBER:1,MODE_ALPHA_NUM:2,MODE_8BIT_BYTE:4,MODE_KANJI:8},d={L:1,M:0,Q:3,H:2},e={PATTERN000:0,PATTERN001:1,PATTERN010:2,PATTERN011:3,PATTERN100:4,PATTERN101:5,PATTERN110:6,PATTERN111:7},f={PATTERN_POSITION_TABLE:[[],[6,18],[6,22],[6,26],[6,30],[6,34],[6,22,38],[6,24,42],[6,26,46],[6,28,50],[6,30,54],[6,32,58],[6,34,62],[6,26,46,66],[6,26,48,70],[6,26,50,74],[6,30,54,78],[6,30,56,82],[6,30,58,86],[6,34,62,90],[6,28,50,72,94],[6,26,50,74,98],[6,30,54,78,102],[6,28,54,80,106],[6,32,58,84,110],[6,30,58,86,114],[6,34,62,90,118],[6,26,50,74,98,122],[6,30,54,78,102,126],[6,26,52,78,104,130],[6,30,56,82,108,134],[6,34,60,86,112,138],[6,30,58,86,114,142],[6,34,62,90,118,146],[6,30,54,78,102,126,150],[6,24,50,76,102,128,154],[6,28,54,80,106,132,158],[6,32,58,84,110,136,162],[6,26,54,82,110,138,166],[6,30,58,86,114,142,170]],G15:1335,G18:7973,G15_MASK:21522,getBCHTypeInfo:function(a){for(var b=a<<10;f.getBCHDigit(b)-f.getBCHDigit(f.G15)>=0;)b^=f.G15<<f.getBCHDigit(b)-f.getBCHDigit(f.G15);return(a<<10|b)^f.G15_MASK},getBCHTypeNumber:function(a){for(var b=a<<12;f.getBCHDigit(b)-f.getBCHDigit(f.G18)>=0;)b^=f.G18<<f.getBCHDigit(b)-f.getBCHDigit(f.G18);return a<<12|b},getBCHDigit:function(a){for(var b=0;0!=a;)b++,a>>>=1;return b},getPatternPosition:function(a){return f.PATTERN_POSITION_TABLE[a-1]},getMask:function(a,b,c){switch(a){case e.PATTERN000:return 0==(b+c)%2;case e.PATTERN001:return 0==b%2;case e.PATTERN010:return 0==c%3;case e.PATTERN011:return 0==(b+c)%3;case e.PATTERN100:return 0==(Math.floor(b/2)+Math.floor(c/3))%2;case e.PATTERN101:return 0==b*c%2+b*c%3;case e.PATTERN110:return 0==(b*c%2+b*c%3)%2;case e.PATTERN111:return 0==(b*c%3+(b+c)%2)%2;default:throw new Error(\"bad maskPattern:\"+a)}},getErrorCorrectPolynomial:function(a){for(var b=new i([1],0),c=0;a>c;c++)b=b.multiply(new i([1,g.gexp(c)],0));return b},getLengthInBits:function(a,b){if(b>=1&&10>b)switch(a){case c.MODE_NUMBER:return 10;case c.MODE_ALPHA_NUM:return 9;case c.MODE_8BIT_BYTE:return 8;case c.MODE_KANJI:return 8;default:throw new Error(\"mode:\"+a)}else if(27>b)switch(a){case c.MODE_NUMBER:return 12;case c.MODE_ALPHA_NUM:return 11;case c.MODE_8BIT_BYTE:return 16;case c.MODE_KANJI:return 10;default:throw new Error(\"mode:\"+a)}else{if(!(41>b))throw new Error(\"type:\"+b);switch(a){case c.MODE_NUMBER:return 14;case c.MODE_ALPHA_NUM:return 13;case c.MODE_8BIT_BYTE:return 16;case c.MODE_KANJI:return 12;default:throw new Error(\"mode:\"+a)}}},getLostPoint:function(a){for(var b=a.getModuleCount(),c=0,d=0;b>d;d++)for(var e=0;b>e;e++){for(var f=0,g=a.isDark(d,e),h=-1;1>=h;h++)if(!(0>d+h||d+h>=b))for(var i=-1;1>=i;i++)0>e+i||e+i>=b||(0!=h||0!=i)&&g==a.isDark(d+h,e+i)&&f++;f>5&&(c+=3+f-5)}for(var d=0;b-1>d;d++)for(var e=0;b-1>e;e++){var j=0;a.isDark(d,e)&&j++,a.isDark(d+1,e)&&j++,a.isDark(d,e+1)&&j++,a.isDark(d+1,e+1)&&j++,(0==j||4==j)&&(c+=3)}for(var d=0;b>d;d++)for(var e=0;b-6>e;e++)a.isDark(d,e)&&!a.isDark(d,e+1)&&a.isDark(d,e+2)&&a.isDark(d,e+3)&&a.isDark(d,e+4)&&!a.isDark(d,e+5)&&a.isDark(d,e+6)&&(c+=40);for(var e=0;b>e;e++)for(var d=0;b-6>d;d++)a.isDark(d,e)&&!a.isDark(d+1,e)&&a.isDark(d+2,e)&&a.isDark(d+3,e)&&a.isDark(d+4,e)&&!a.isDark(d+5,e)&&a.isDark(d+6,e)&&(c+=40);for(var k=0,e=0;b>e;e++)for(var d=0;b>d;d++)a.isDark(d,e)&&k++;var l=Math.abs(100*k/b/b-50)/5;return c+=10*l}},g={glog:function(a){if(1>a)throw new Error(\"glog(\"+a+\")\");return g.LOG_TABLE[a]},gexp:function(a){for(;0>a;)a+=255;for(;a>=256;)a-=255;return g.EXP_TABLE[a]},EXP_TABLE:new Array(256),LOG_TABLE:new Array(256)},h=0;8>h;h++)g.EXP_TABLE[h]=1<<h;for(var h=8;256>h;h++)g.EXP_TABLE[h]=g.EXP_TABLE[h-4]^g.EXP_TABLE[h-5]^g.EXP_TABLE[h-6]^g.EXP_TABLE[h-8];for(var h=0;255>h;h++)g.LOG_TABLE[g.EXP_TABLE[h]]=h;i.prototype={get:function(a){return this.num[a]},getLength:function(){return this.num.length},multiply:function(a){for(var b=new Array(this.getLength()+a.getLength()-1),c=0;c<this.getLength();c++)for(var d=0;d<a.getLength();d++)b[c+d]^=g.gexp(g.glog(this.get(c))+g.glog(a.get(d)));return new i(b,0)},mod:function(a){if(this.getLength()-a.getLength()<0)return this;for(var b=g.glog(this.get(0))-g.glog(a.get(0)),c=new Array(this.getLength()),d=0;d<this.getLength();d++)c[d]=this.get(d);for(var d=0;d<a.getLength();d++)c[d]^=g.gexp(g.glog(a.get(d))+b);return new i(c,0).mod(a)}},j.RS_BLOCK_TABLE=[[1,26,19],[1,26,16],[1,26,13],[1,26,9],[1,44,34],[1,44,28],[1,44,22],[1,44,16],[1,70,55],[1,70,44],[2,35,17],[2,35,13],[1,100,80],[2,50,32],[2,50,24],[4,25,9],[1,134,108],[2,67,43],[2,33,15,2,34,16],[2,33,11,2,34,12],[2,86,68],[4,43,27],[4,43,19],[4,43,15],[2,98,78],[4,49,31],[2,32,14,4,33,15],[4,39,13,1,40,14],[2,121,97],[2,60,38,2,61,39],[4,40,18,2,41,19],[4,40,14,2,41,15],[2,146,116],[3,58,36,2,59,37],[4,36,16,4,37,17],[4,36,12,4,37,13],[2,86,68,2,87,69],[4,69,43,1,70,44],[6,43,19,2,44,20],[6,43,15,2,44,16],[4,101,81],[1,80,50,4,81,51],[4,50,22,4,51,23],[3,36,12,8,37,13],[2,116,92,2,117,93],[6,58,36,2,59,37],[4,46,20,6,47,21],[7,42,14,4,43,15],[4,133,107],[8,59,37,1,60,38],[8,44,20,4,45,21],[12,33,11,4,34,12],[3,145,115,1,146,116],[4,64,40,5,65,41],[11,36,16,5,37,17],[11,36,12,5,37,13],[5,109,87,1,110,88],[5,65,41,5,66,42],[5,54,24,7,55,25],[11,36,12],[5,122,98,1,123,99],[7,73,45,3,74,46],[15,43,19,2,44,20],[3,45,15,13,46,16],[1,135,107,5,136,108],[10,74,46,1,75,47],[1,50,22,15,51,23],[2,42,14,17,43,15],[5,150,120,1,151,121],[9,69,43,4,70,44],[17,50,22,1,51,23],[2,42,14,19,43,15],[3,141,113,4,142,114],[3,70,44,11,71,45],[17,47,21,4,48,22],[9,39,13,16,40,14],[3,135,107,5,136,108],[3,67,41,13,68,42],[15,54,24,5,55,25],[15,43,15,10,44,16],[4,144,116,4,145,117],[17,68,42],[17,50,22,6,51,23],[19,46,16,6,47,17],[2,139,111,7,140,112],[17,74,46],[7,54,24,16,55,25],[34,37,13],[4,151,121,5,152,122],[4,75,47,14,76,48],[11,54,24,14,55,25],[16,45,15,14,46,16],[6,147,117,4,148,118],[6,73,45,14,74,46],[11,54,24,16,55,25],[30,46,16,2,47,17],[8,132,106,4,133,107],[8,75,47,13,76,48],[7,54,24,22,55,25],[22,45,15,13,46,16],[10,142,114,2,143,115],[19,74,46,4,75,47],[28,50,22,6,51,23],[33,46,16,4,47,17],[8,152,122,4,153,123],[22,73,45,3,74,46],[8,53,23,26,54,24],[12,45,15,28,46,16],[3,147,117,10,148,118],[3,73,45,23,74,46],[4,54,24,31,55,25],[11,45,15,31,46,16],[7,146,116,7,147,117],[21,73,45,7,74,46],[1,53,23,37,54,24],[19,45,15,26,46,16],[5,145,115,10,146,116],[19,75,47,10,76,48],[15,54,24,25,55,25],[23,45,15,25,46,16],[13,145,115,3,146,116],[2,74,46,29,75,47],[42,54,24,1,55,25],[23,45,15,28,46,16],[17,145,115],[10,74,46,23,75,47],[10,54,24,35,55,25],[19,45,15,35,46,16],[17,145,115,1,146,116],[14,74,46,21,75,47],[29,54,24,19,55,25],[11,45,15,46,46,16],[13,145,115,6,146,116],[14,74,46,23,75,47],[44,54,24,7,55,25],[59,46,16,1,47,17],[12,151,121,7,152,122],[12,75,47,26,76,48],[39,54,24,14,55,25],[22,45,15,41,46,16],[6,151,121,14,152,122],[6,75,47,34,76,48],[46,54,24,10,55,25],[2,45,15,64,46,16],[17,152,122,4,153,123],[29,74,46,14,75,47],[49,54,24,10,55,25],[24,45,15,46,46,16],[4,152,122,18,153,123],[13,74,46,32,75,47],[48,54,24,14,55,25],[42,45,15,32,46,16],[20,147,117,4,148,118],[40,75,47,7,76,48],[43,54,24,22,55,25],[10,45,15,67,46,16],[19,148,118,6,149,119],[18,75,47,31,76,48],[34,54,24,34,55,25],[20,45,15,61,46,16]],j.getRSBlocks=function(a,b){var c=j.getRsBlockTable(a,b);if(void 0==c)throw new Error(\"bad rs block @ typeNumber:\"+a+\"/errorCorrectLevel:\"+b);for(var d=c.length/3,e=[],f=0;d>f;f++)for(var g=c[3*f+0],h=c[3*f+1],i=c[3*f+2],k=0;g>k;k++)e.push(new j(h,i));return e},j.getRsBlockTable=function(a,b){switch(b){case d.L:return j.RS_BLOCK_TABLE[4*(a-1)+0];case d.M:return j.RS_BLOCK_TABLE[4*(a-1)+1];case d.Q:return j.RS_BLOCK_TABLE[4*(a-1)+2];case d.H:return j.RS_BLOCK_TABLE[4*(a-1)+3];default:return void 0}},k.prototype={get:function(a){var b=Math.floor(a/8);return 1==(1&this.buffer[b]>>>7-a%8)},put:function(a,b){for(var c=0;b>c;c++)this.putBit(1==(1&a>>>b-c-1))},getLengthInBits:function(){return this.length},putBit:function(a){var b=Math.floor(this.length/8);this.buffer.length<=b&&this.buffer.push(0),a&&(this.buffer[b]|=128>>>this.length%8),this.length++}};var l=[[17,14,11,7],[32,26,20,14],[53,42,32,24],[78,62,46,34],[106,84,60,44],[134,106,74,58],[154,122,86,64],[192,152,108,84],[230,180,130,98],[271,213,151,119],[321,251,177,137],[367,287,203,155],[425,331,241,177],[458,362,258,194],[520,412,292,220],[586,450,322,250],[644,504,364,280],[718,560,394,310],[792,624,442,338],[858,666,482,382],[929,711,509,403],[1003,779,565,439],[1091,857,611,461],[1171,911,661,511],[1273,997,715,535],[1367,1059,751,593],[1465,1125,805,625],[1528,1190,868,658],[1628,1264,908,698],[1732,1370,982,742],[1840,1452,1030,790],[1952,1538,1112,842],[2068,1628,1168,898],[2188,1722,1228,958],[2303,1809,1283,983],[2431,1911,1351,1051],[2563,1989,1423,1093],[2699,2099,1499,1139],[2809,2213,1579,1219],[2953,2331,1663,1273]],o=function(){var a=function(a,b){this._el=a,this._htOption=b};return a.prototype.draw=function(a){function g(a,b){var c=document.createElementNS(\"http://www.w3.org/2000/svg\",a);for(var d in b)b.hasOwnProperty(d)&&c.setAttribute(d,b[d]);return c}var b=this._htOption,c=this._el,d=a.getModuleCount();Math.floor(b.width/d),Math.floor(b.height/d),this.clear();var h=g(\"svg\",{viewBox:\"0 0 \"+String(d)+\" \"+String(d),width:\"100%\",height:\"100%\",fill:b.colorLight});h.setAttributeNS(\"http://www.w3.org/2000/xmlns/\",\"xmlns:xlink\",\"http://www.w3.org/1999/xlink\"),c.appendChild(h),h.appendChild(g(\"rect\",{fill:b.colorDark,width:\"1\",height:\"1\",id:\"template\"}));for(var i=0;d>i;i++)for(var j=0;d>j;j++)if(a.isDark(i,j)){var k=g(\"use\",{x:String(i),y:String(j)});k.setAttributeNS(\"http://www.w3.org/1999/xlink\",\"href\",\"#template\"),h.appendChild(k)}},a.prototype.clear=function(){for(;this._el.hasChildNodes();)this._el.removeChild(this._el.lastChild)},a}(),p=\"svg\"===document.documentElement.tagName.toLowerCase(),q=p?o:m()?function(){function a(){this._elImage.src=this._elCanvas.toDataURL(\"image/png\"),this._elImage.style.display=\"block\",this._elCanvas.style.display=\"none\"}function d(a,b){var c=this;if(c._fFail=b,c._fSuccess=a,null===c._bSupportDataURI){var d=document.createElement(\"img\"),e=function(){c._bSupportDataURI=!1,c._fFail&&_fFail.call(c)},f=function(){c._bSupportDataURI=!0,c._fSuccess&&c._fSuccess.call(c)};return d.onabort=e,d.onerror=e,d.onload=f,d.src=\"data:image/gif;base64,iVBORw0KGgoAAAANSUhEUgAAAAUAAAAFCAYAAACNbyblAAAAHElEQVQI12P4//8/w38GIAXDIBKE0DHxgljNBAAO9TXL0Y4OHwAAAABJRU5ErkJggg==\",void 0}c._bSupportDataURI===!0&&c._fSuccess?c._fSuccess.call(c):c._bSupportDataURI===!1&&c._fFail&&c._fFail.call(c)}if(this._android&&this._android<=2.1){var b=1/window.devicePixelRatio,c=CanvasRenderingContext2D.prototype.drawImage;CanvasRenderingContext2D.prototype.drawImage=function(a,d,e,f,g,h,i,j){if(\"nodeName\"in a&&/img/i.test(a.nodeName))for(var l=arguments.length-1;l>=1;l--)arguments[l]=arguments[l]*b;else\"undefined\"==typeof j&&(arguments[1]*=b,arguments[2]*=b,arguments[3]*=b,arguments[4]*=b);c.apply(this,arguments)}}var e=function(a,b){this._bIsPainted=!1,this._android=n(),this._htOption=b,this._elCanvas=document.createElement(\"canvas\"),this._elCanvas.width=b.width,this._elCanvas.height=b.height,a.appendChild(this._elCanvas),this._el=a,this._oContext=this._elCanvas.getContext(\"2d\"),this._bIsPainted=!1,this._elImage=document.createElement(\"img\"),this._elImage.style.display=\"none\",this._el.appendChild(this._elImage),this._bSupportDataURI=null};return e.prototype.draw=function(a){var b=this._elImage,c=this._oContext,d=this._htOption,e=a.getModuleCount(),f=d.width/e,g=d.height/e,h=Math.round(f),i=Math.round(g);b.style.display=\"none\",this.clear();for(var j=0;e>j;j++)for(var k=0;e>k;k++){var l=a.isDark(j,k),m=k*f,n=j*g;c.strokeStyle=l?d.colorDark:d.colorLight,c.lineWidth=1,c.fillStyle=l?d.colorDark:d.colorLight,c.fillRect(m,n,f,g),c.strokeRect(Math.floor(m)+.5,Math.floor(n)+.5,h,i),c.strokeRect(Math.ceil(m)-.5,Math.ceil(n)-.5,h,i)}this._bIsPainted=!0},e.prototype.makeImage=function(){this._bIsPainted&&d.call(this,a)},e.prototype.isPainted=function(){return this._bIsPainted},e.prototype.clear=function(){this._oContext.clearRect(0,0,this._elCanvas.width,this._elCanvas.height),this._bIsPainted=!1},e.prototype.round=function(a){return a?Math.floor(1e3*a)/1e3:a},e}():function(){var a=function(a,b){this._el=a,this._htOption=b};return a.prototype.draw=function(a){for(var b=this._htOption,c=this._el,d=a.getModuleCount(),e=Math.floor(b.width/d),f=Math.floor(b.height/d),g=['<table style=\"border:0;border-collapse:collapse;\">'],h=0;d>h;h++){g.push(\"<tr>\");for(var i=0;d>i;i++)g.push('<td style=\"border:0;border-collapse:collapse;padding:0;margin:0;width:'+e+\"px;height:\"+f+\"px;background-color:\"+(a.isDark(h,i)?b.colorDark:b.colorLight)+';\"></td>');g.push(\"</tr>\")}g.push(\"</table>\"),c.innerHTML=g.join(\"\");var j=c.childNodes[0],k=(b.width-j.offsetWidth)/2,l=(b.height-j.offsetHeight)/2;k>0&&l>0&&(j.style.margin=l+\"px \"+k+\"px\")},a.prototype.clear=function(){this._el.innerHTML=\"\"},a}();QRCode=function(a,b){if(this._htOption={width:256,height:256,typeNumber:4,colorDark:\"#000000\",colorLight:\"#ffffff\",correctLevel:d.H},\"string\"==typeof b&&(b={text:b}),b)for(var c in b)this._htOption[c]=b[c];\"string\"==typeof a&&(a=document.getElementById(a)),this._android=n(),this._el=a,this._oQRCode=null,this._oDrawing=new q(this._el,this._htOption),this._htOption.text&&this.makeCode(this._htOption.text)},QRCode.prototype.makeCode=function(a){this._oQRCode=new b(r(a,this._htOption.correctLevel),this._htOption.correctLevel),this._oQRCode.addData(a),this._oQRCode.make(),this._el.title=a,this._oDrawing.draw(this._oQRCode),this.makeImage()},QRCode.prototype.makeImage=function(){\"function\"==typeof this._oDrawing.makeImage&&(!this._android||this._android>=3)&&this._oDrawing.makeImage()},QRCode.prototype.clear=function(){this._oDrawing.clear()},QRCode.CorrectLevel=d}();";

export function renderPairingHtml(data: PairingPageData): string {
  const links = linksOf(data);
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>DSH Mobile · 扫码配对</title>
  <style>${ADMIN_CSS}${PAIRING_CSS}  </style>
</head>
<body>
  <div class="container">
    <div class="card">
      <div class="page-nav-row"><a class="btn" id="nav-bindings" href="${escapeHtml(links.bindingsPage)}" style="padding: 6px 12px; font-size: 12px;">🖥️ 已配对设备</a></div>
      <h1>📱 DSH Mobile 配对</h1>
      <p class="subtitle">在手机上打开 <strong>DSH Mobile</strong> App，点击「扫码配对」扫描下方二维码：</p>
      <div class="qr-wrapper"><div id="qrcode"></div></div>
      <div class="code-box">
        <div><div style="font-size: 11px; color: var(--text-muted); text-align: left;">一次性配对码</div><div class="code-text" id="code-val">${escapeHtml(data.code)}</div></div>
        <button class="btn" id="btn-copy-code" onclick="copyCode()">📋 复制</button>
      </div>
      <div style="width: 100%;">
        <div class="status-text"><span id="timer-text">有效时间剩余: 60秒</span><button class="btn" id="btn-refresh" onclick="refreshPairing()" style="padding: 4px 10px; font-size: 12px;">🔄 刷新配对码</button></div>
        <div class="timer-bar-wrap"><div class="timer-bar" id="timer-bar"></div></div>
      </div>
      <div class="ip-picker"><label for="ip-select" style="color: var(--text-muted); white-space: nowrap;">电脑 Tailscale IP:</label><select id="ip-select" onchange="onIpChange(this.value)"></select></div>
      <div class="steps"><ol><li>手机与电脑连接到<strong>同一 Tailscale 虚拟内网</strong></li><li>打开手机 App，点击主界面的<strong>「扫码配对」</strong></li><li>对准上方二维码扫码，手机会自动完成硬件证书安全绑定</li></ol></div>
      <details><summary>⚙️ 高级连接参数与手动填报信息</summary>
        <div class="raw-info">
          <div><strong>电脑端名称:</strong> ${escapeHtml(data.hostName)} (${escapeHtml(data.hostId.slice(0, 10))}...)</div>
          <div style="margin-top: 4px;"><strong>WSS 地址:</strong> <span id="info-ws">${escapeHtml(data.wsUrl)}</span></div>
          <div style="margin-top: 4px;"><strong>TLS 证书指纹:</strong> <span id="info-fp">${escapeHtml(data.tlsFp)}</span></div>
          <div style="margin-top: 6px;">
            <button class="btn" style="padding: 4px 8px; font-size: 11px;" onclick="copyUri()">复制完整配对 URI</button>
            <a href="${escapeHtml(links.pairNewJson)}" target="_blank" class="btn" style="padding: 4px 8px; font-size: 11px; text-decoration: none;">查看原始 JSON</a>
          </div>
        </div>
      </details>
    </div>
  </div>
  <div class="toast" id="toast"></div>
  <script>${INLINED_QRCODE_JS}</script>
  <script>
    let state = ${safeJson({ ...data, adminToken: data.adminToken ?? null, links })};
    let currentUri = state.pairingUri;
    let qrInstance = null;
    let timerInterval = null;
    function showToast(msg) {
      const el = document.getElementById("toast"); el.textContent = msg; el.classList.add("show");
      setTimeout(() => el.classList.remove("show"), 2000);
    }
    function authHeaders() {
      // Cookie-authenticated surfaces render no token at all; the DSH browser
      // cookie rides along with same-origin fetches automatically.
      return state.adminToken ? { "authorization": "Bearer " + state.adminToken } : {};
    }
    function copyText(txt, okMsg) {
      navigator.clipboard.writeText(txt).then(() => showToast(okMsg || "已复制！")).catch(() => {
        const inp = document.createElement("input"); inp.value = txt; document.body.appendChild(inp); inp.select();
        document.execCommand("copy"); document.body.removeChild(inp); showToast(okMsg || "已复制！");
      });
    }
    function copyCode() { copyText(state.code, "已复制配对码！"); }
    function copyUri() { copyText(currentUri, "已复制完整配对链接！"); }
    function renderQr(uri) {
      currentUri = uri; const el = document.getElementById("qrcode"); el.innerHTML = "";
      qrInstance = new QRCode(el, { text: uri, width: 220, height: 220, colorDark: "#000000", colorLight: "#ffffff", correctLevel: QRCode.CorrectLevel.M });
    }
    function updateIpOptions() {
      const sel = document.getElementById("ip-select"); sel.innerHTML = "";
      const ips = state.tailnetAddresses && state.tailnetAddresses.length ? state.tailnetAddresses : [state.currentIp];
      ips.forEach(ip => {
        const opt = document.createElement("option"); opt.value = ip; opt.textContent = ip + (ip === state.currentIp ? " (推荐)" : "");
        if (ip === state.currentIp) opt.selected = true; sel.appendChild(opt);
      });
    }
    function startTimer(expiresAt) {
      if (timerInterval) clearInterval(timerInterval);
      const totalSec = Math.max(1, Math.round((expiresAt - Date.now()) / 1000));
      function tick() {
        const remaining = Math.max(0, Math.round((expiresAt - Date.now()) / 1000));
        document.getElementById("timer-text").textContent = remaining > 0 ? ("有效时间剩余: " + remaining + "秒") : "配对码已过期，请刷新";
        const pct = Math.max(0, Math.min(100, (remaining / totalSec) * 100));
        document.getElementById("timer-bar").style.width = pct + "%";
        if (remaining <= 0) { clearInterval(timerInterval); document.getElementById("timer-bar").style.background = "var(--danger)"; }
      }
      tick(); timerInterval = setInterval(tick, 1000);
    }
    function withParam(url, key, value) {
      // Link tables are built by the Host; appending blindly would break a
      // surface that renders them without a query string.
      return url + (url.indexOf("?") >= 0 ? "&" : "?") + key + "=" + encodeURIComponent(value);
    }
    function onIpChange(newIp) { refreshPairing(newIp); }
    function refreshPairing(ip) {
      const targetIp = ip || document.getElementById("ip-select").value || state.currentIp;
      fetch(withParam(state.links.pairNewJson, "ip", targetIp), { headers: authHeaders() })
        .then(r => { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); }).then(res => {
          if (res.error) throw new Error(typeof res.error === "string" ? res.error : "admin error");
          state.code = res.code; state.expiresAt = res.expiresAt; state.pairingUri = res.pairingUri;
          if (res.qr && res.qr.u) state.wsUrl = res.qr.u;
          state.currentIp = targetIp; document.getElementById("code-val").textContent = res.code;
          document.getElementById("info-ws").textContent = state.wsUrl;
          document.getElementById("timer-bar").style.background = "var(--accent)";
          renderQr(res.pairingUri); startTimer(res.expiresAt); showToast("配对码已刷新！");
        }).catch(err => { showToast("刷新失败: " + err.message); });
    }
    window.addEventListener("DOMContentLoaded", () => { updateIpOptions(); renderQr(state.pairingUri); startTimer(state.expiresAt); });
  </script>
</body>
</html>`;
}

export function renderBindingsHtml(data: BindingsPageData): string {
  const links = linksOf(data);
  const cards = data.items
    .slice()
    .sort((left, right) => Number(left.revokedAt !== null) - Number(right.revokedAt !== null) || right.createdAt - left.createdAt)
    .map((item, index) => renderBindingCard(item, index))
    .join("\n");
  const body =
    data.items.length === 0
      ? `      <div class="empty">
        <div class="empty-icon">📭</div>
        <p class="subtitle">尚未配对任何设备</p>
        <p class="subtitle">用手机 App 扫描配对二维码即可添加第一台设备。</p>
        <a class="btn" href="${escapeHtml(links.pairPage)}">➜ 前往配对页</a>
      </div>`
      : `${cards}`;
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>DSH Mobile · 已配对设备</title>
  <style>${ADMIN_CSS}${BINDINGS_CSS}  </style>
</head>
<body class="layout-top">
  <div class="container wide">
    <div class="page-nav">
      <a class="btn" id="nav-pairing" href="${escapeHtml(links.pairPage)}">← 返回配对页</a>
      <span class="spacer"></span>
      <button class="btn" id="btn-reload" onclick="reloadList()" style="padding: 6px 12px; font-size: 12px;">🔄 刷新列表</button>
    </div>
    <div class="card list-card">
      <div class="list-head">
        <h1>🖥️ 已配对设备</h1>
        <span class="count" id="count">共 ${data.items.length} 条绑定 · 主机 ${escapeHtml(data.hostId.slice(0, 10))}…</span>
      </div>
${body}
      <p class="footnote">说明：当前 bridge 不采集设备的「最后活跃时间 / IP 区域」，因此列表不展示该字段（不虚构数据）。<br>
      解绑只吊销单条 binding；「吊销此设备」会同时吊销该 deviceId 下的全部 binding，并关闭在线连接，不可撤销。</p>
    </div>
  </div>

  <div class="modal-mask" id="confirm-mask" hidden>
    <div class="card modal" role="dialog" aria-modal="true" aria-labelledby="confirm-title">
      <h2 id="confirm-title">确认操作</h2>
      <p class="subtitle" id="confirm-desc"></p>
      <label class="modal-check"><input type="checkbox" id="confirm-check"> 我已知晓该操作不可撤销</label>
      <input class="modal-input" id="confirm-input" autocomplete="off" spellcheck="false" placeholder="">
      <p class="modal-hint" id="confirm-hint"></p>
      <div class="modal-actions">
        <button class="btn" id="confirm-cancel" onclick="closeConfirm()">取消</button>
        <button class="btn btn-danger" id="confirm-submit" disabled onclick="submitConfirm()">确认执行</button>
      </div>
    </div>
  </div>

  <div class="toast" id="toast"></div>
  <script>
    var state = ${safeJson({ adminToken: data.adminToken ?? null, links })};
    var pendingAction = null;

    function authHeaders(contentType) {
      var headers = {};
      if (contentType) headers["content-type"] = contentType;
      // A cookie-authenticated surface renders no token; the DSH browser cookie
      // rides along with same-origin fetches automatically.
      if (state.adminToken) headers["authorization"] = "Bearer " + state.adminToken;
      return headers;
    }
    function showToast(msg, isError) {      var el = document.getElementById("toast");
      el.textContent = msg; el.classList.add("show");
      el.classList.toggle("error", !!isError);
      setTimeout(function () { el.classList.remove("show"); }, 2600);
    }
    function fmtTime(text) {
      var ts = Number(text);
      if (!ts) return "-";
      try { return new Date(ts).toLocaleString(); } catch (e) { return new Date(ts).toISOString(); }
    }
    function formatTimes() {
      var nodes = document.querySelectorAll("time[data-ts]");
      for (var i = 0; i < nodes.length; i += 1) {
        var ts = Number(nodes[i].getAttribute("data-ts"));
        nodes[i].textContent = ts ? fmtTime(ts) : "未记录";
      }
    }
    function openConfirm(button) {
      var kind = button.getAttribute("data-action");
      var display = button.getAttribute("data-display");
      var expect = button.getAttribute("data-expect");
      pendingAction = {
        kind: kind,
        bindingId: button.getAttribute("data-binding-id"),
        deviceId: button.getAttribute("data-device-id"),
        expect: expect,
        label: display,
      };
      var title = kind === "device" ? "吊销此设备" : "解绑此绑定";
      var desc = kind === "device"
        ? "将吊销设备 " + display + " 名下的全部 binding，并立即关闭其在线连接；该设备需要重新配对才能再次连接。"
        : "将吊销 bindings " + display + " 的单条绑定；该设备需要重新配对才能再次连接，其他绑定不受影响。";
      document.getElementById("confirm-title").textContent = title;
      document.getElementById("confirm-desc").textContent = desc;
      var input = document.getElementById("confirm-input");
      input.value = ""; input.placeholder = "请输入：" + display;
      document.getElementById("confirm-check").checked = false;
      document.getElementById("confirm-submit").disabled = true;
      document.getElementById("confirm-hint").textContent = "需要同时勾选确认框并输入上方的名称。";
      document.getElementById("confirm-hint").className = "modal-hint";
      document.getElementById("confirm-mask").hidden = false;
      input.focus();
    }
    function closeConfirm() {
      pendingAction = null;
      document.getElementById("confirm-mask").hidden = true;
    }
    function confirmReady() {
      if (!pendingAction) return false;
      var checked = document.getElementById("confirm-check").checked;
      var typed = document.getElementById("confirm-input").value.trim();
      return checked && typed.toLowerCase() === String(pendingAction.expect).toLowerCase();
    }
    function syncSubmit() {
      var ready = confirmReady();
      document.getElementById("confirm-submit").disabled = !ready;
      var hint = document.getElementById("confirm-hint");
      var checked = document.getElementById("confirm-check").checked;
      var typed = document.getElementById("confirm-input").value.trim();
      if (!checked) { hint.textContent = "请先勾选「我已知晓该操作不可撤销」。"; hint.className = "modal-hint"; }
      else if (typed.toLowerCase() !== String(pendingAction ? pendingAction.expect : "").toLowerCase()) { hint.textContent = "输入的名称不匹配，请重新输入。"; hint.className = "modal-hint warn"; }
      else { hint.textContent = "确认无误，可以执行。"; hint.className = "modal-hint"; }
    }
    function submitConfirm() {
      if (!confirmReady() || !pendingAction) return;
      var payload = pendingAction.kind === "binding"
        ? { bindingId: pendingAction.bindingId, confirm: pendingAction.expect }
        : { deviceId: pendingAction.deviceId, confirm: pendingAction.expect };
      var submit = document.getElementById("confirm-submit");
      submit.disabled = true;
      fetch(state.links.revoke, {
        method: "POST",
        headers: authHeaders("application/json"),
        body: JSON.stringify(payload),
      }).then(function (response) {
        return response.text().then(function (text) {
          var json;
          try { json = JSON.parse(text); } catch (e) { json = undefined; }
          if (!response.ok) throw new Error((json && json.error) ? String(json.error) : ("HTTP " + response.status));
          return json || {};
        });
      }).then(function (result) {
        closeConfirm();
        showToast("操作成功，列表即将刷新…");
        setTimeout(function () { location.reload(); }, 700);
      }).catch(function (error) {
        showToast("操作失败: " + error.message, true);
        submit.disabled = false;
      });
    }
    function reloadList() { location.reload(); }
    window.addEventListener("DOMContentLoaded", function () {
      formatTimes();
      var check = document.getElementById("confirm-check");
      var input = document.getElementById("confirm-input");
      check.addEventListener("change", syncSubmit);
      input.addEventListener("input", syncSubmit);
      var actions = document.querySelectorAll("[data-action]");
      for (var i = 0; i < actions.length; i += 1) actions[i].addEventListener("click", function () { openConfirm(this); });
      input.addEventListener("keydown", function (event) {
        if (event.key === "Enter" && !document.getElementById("confirm-submit").disabled) submitConfirm();
        if (event.key === "Escape") closeConfirm();
      });
      document.getElementById("confirm-mask").addEventListener("click", function (event) {
        if (event.target === document.getElementById("confirm-mask")) closeConfirm();
      });
    });
  </script>
</body>
</html>`;
}

function renderBindingCard(item: BindingItem, index: number): string {
  const revoked = item.revokedAt !== null;
  const name = item.deviceName && item.deviceName.length > 0 ? item.deviceName : item.deviceId.slice(0, 8) + "…";
  const platform = item.platform && item.platform.length > 0 ? item.platform : "未上报";
  const expectValue = item.deviceName && item.deviceName.length > 0 ? item.deviceName : item.deviceId;
  const expectedDisplay = item.deviceName && item.deviceName.length > 0 ? item.deviceName : item.deviceId.slice(0, 8);
  const shared = `data-binding-id="${escapeHtml(item.bindingId)}" data-device-id="${escapeHtml(item.deviceId)}" data-expect="${escapeHtml(expectValue)}" data-display="${escapeHtml(expectedDisplay)}"`;
  const revokedLabel = revoked && item.revokedAt !== null
    ? `已吊销 · ${escapeHtml(new Date(item.revokedAt).toLocaleString("zh-CN"))}`
    : "";
  const actions = revoked
    ? `        <div class="binding-actions"><span class="footnote" id="revoked-at-${index}">${revokedLabel}</span></div>`
    : `        <div class="binding-actions">
          <button class="btn" data-action="binding" ${shared}>解绑此绑定</button>
          <button class="btn btn-danger" data-action="device" ${shared}>吊销此设备</button>
        </div>`;
  return `      <div class="binding${revoked ? " revoked" : ""}" id="binding-${index}">
        <div class="binding-top">
          <div class="device-name"><span title="${escapeHtml(item.deviceId)}">${escapeHtml(name)}</span></div>
          <span class="badge ${revoked ? "badge-revoked" : "badge-active"}">${revoked ? "已吊销" : "有效"}</span>
        </div>
        <div class="meta">
          <div><b>设备 ID</b><span class="mono" title="${escapeHtml(item.deviceId)}">${escapeHtml(item.deviceId.slice(0, 8))}…</span></div>
          <div><b>平台</b><span>${escapeHtml(platform)}</span></div>
          <div><b>角色</b><span>${escapeHtml(item.role)}</span></div>
          <div><b>配对时间</b><time data-ts="${item.createdAt}">${escapeHtml(new Date(item.createdAt).toISOString())}</time></div>
          <div><b>证书到期</b><time data-ts="${item.certificateExpiresAt}">${escapeHtml(new Date(item.certificateExpiresAt).toISOString())}</time></div>
          <div><b>授权轮次</b><span>authEpoch ${item.authEpoch}</span></div>
          <div><b>绑定 ID</b><span class="mono" title="${escapeHtml(item.bindingId)}">${escapeHtml(item.bindingId.slice(0, 8))}…</span></div>
        </div>
${actions}
      </div>`;
}
