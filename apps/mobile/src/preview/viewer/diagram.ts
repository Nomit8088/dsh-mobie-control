import { diagramWorker } from "./diagram.generated.ts";

export function diagramDocument(code: string, nonce: string) {
  const literal = (value: string) => JSON.stringify(value).replace(/</g, "\\u003c");
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=8, user-scalable=yes">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; worker-src blob:; img-src blob:; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
<style nonce="${nonce}">body{margin:0;display:flex;min-height:100vh;font:16px system-ui;color:#27272a;background:white}div,img{margin:auto;flex:none}img{width:100vw}</style>
<div>正在绘制…</div><script nonce="${nonce}">
const statusLine = document.querySelector('div');
const fail = () => { statusLine.textContent = '无法绘制此图，请返回查看源码'; };
let pinch;
window.fitDiagram = () => {
  pinch = null;
  const image = document.images[0];
  if (image) image.style.width = '100vw';
  window.scrollTo(0, 0);
};
function fingers(touches) {
  const [a, b] = touches;
  return { x: (a.clientX+b.clientX)/2, y: (a.clientY+b.clientY)/2,
    distance: Math.max(1, Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY)) };
}
document.addEventListener('touchstart', event => {
  const image = document.images[0];
  if (event.touches.length !== 2 || !image) return;
  event.preventDefault();
  pinch = { ...fingers(event.touches), rect: image.getBoundingClientRect() };
}, {passive:false});
document.addEventListener('touchmove', event => {
  if (!pinch || event.touches.length !== 2) return;
  event.preventDefault();
  const position = fingers(event.touches);
  const image = document.images[0];
  const rect = pinch.rect;
  image.style.width = Math.min(innerWidth * 8, Math.max(innerWidth, rect.width * position.distance / pinch.distance)) + 'px';
  const next = image.getBoundingClientRect();
  window.scrollBy(next.left + (pinch.x - rect.left) * next.width / rect.width - position.x,
    next.top + (pinch.y - rect.top) * next.height / rect.height - position.y);
}, {passive:false});
document.addEventListener('touchend', () => { pinch = null; });
document.addEventListener('touchcancel', () => { pinch = null; });
try {
  const url = URL.createObjectURL(new Blob([${literal(diagramWorker)}], {type:'text/javascript'}));
  const worker = new Worker(url);
  const stop = () => { worker.terminate(); URL.revokeObjectURL(url); clearTimeout(timeout); };
  const timeout = setTimeout(() => { stop(); fail(); }, 5000);
  worker.onerror = () => { stop(); fail(); };
  worker.onmessage = ({data}) => {
    stop();
    const image = new Image();
    image.alt = 'Mermaid 图表';
    image.onload = () => statusLine.replaceWith(image);
    image.onerror = fail;
    image.src = URL.createObjectURL(new Blob([data], {type:'image/svg+xml'}));
  };
  worker.postMessage(${literal(code)});
} catch { fail(); }
</script>`;
}
