import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';

export const CONSOLE_WHALE_MAID_PATH = '/assets/cetus-whale-maid.svg';

// Original Coucou design/avatars/blue-maid.svg. Its exported 1024 px PNG matches
// the source hash in the App's icon metrics. Keep assets beside src and lib.
const whaleMaidFile = new URL('../assets/cetus-whale-maid.svg', import.meta.url);

export async function handleConsoleBrandAsset(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  if (path !== CONSOLE_WHALE_MAID_PATH) return false;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Length': '0' });
    res.end();
    return true;
  }

  const bytes = await readFile(whaleMaidFile);
  if (res.destroyed) return true;
  res.writeHead(200, {
    'Content-Type': 'image/svg+xml',
    'Content-Length': bytes.length,
    'Cache-Control': 'public, max-age=3600',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; sandbox",
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(req.method === 'HEAD' ? undefined : bytes);
  return true;
}
