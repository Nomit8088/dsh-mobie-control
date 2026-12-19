import { diagramWorker } from "./diagram.generated.ts";

export function diagramDocument(code: string, nonce: string) {
  const literal = (value: string) => JSON.stringify(value).replace(/</g, "\\u003c");
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=8, user-scalable=yes">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; worker-src blob:; img-src blob:; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
<style nonce="${nonce}">body{margin:0;display:grid;min-height:100vh;place-items:center;font:16px system-ui;color:#27272a;background:white}img{width:100vw}</style>
<div>正在绘制…</div><script nonce="${nonce}">
const statusLine = document.querySelector('div');
const fail = () => { statusLine.textContent = '无法绘制此图，请返回查看源码'; };
try {
  const url = URL.createObjectURL(new Blob([${literal(diagramWorker)}], {type:'text/javascript'}));
  const worker = new Worker(url);
  const stop = () => { worker.terminate(); URL.revokeObjectURL(url); clearTimeout(timeout); };
  const timeout = setTimeout(() => { stop(); fail(); }, 5000);
  worker.onerror = () => { stop(); fail(); };
  worker.onmessage = ({data}) => {
    stop();
    const image = new Image();
    image.onload = () => statusLine.replaceWith(image);
    image.onerror = fail;
    image.src = URL.createObjectURL(new Blob([data], {type:'image/svg+xml'}));
  };
  worker.postMessage(${literal(code)});
} catch { fail(); }
</script>`;
}
