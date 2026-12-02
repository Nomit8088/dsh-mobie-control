import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { CODEX_COLORS } from '../../apps/mobile/src/ui/codex/palette.ts';

const here = (path) => new URL(path, import.meta.url);
const [template, brand] = await Promise.all([
  readFile(here('landscape.html'), 'utf8'),
  readFile(here('../../apps/mobile/assets/brand/whale-maid.png')),
]);
const colors = Object.entries(CODEX_COLORS).map(([scheme, values]) =>
  `.phone[data-scheme="${scheme}"] { ${Object.entries(values).map(([key, value]) => `--${key}: ${value};`).join(' ')} }`,
).join('\n');
const html = template
  .replace('/* APP_PALETTE */', () => colors)
  .replaceAll('APP_BRAND', () => `data:image/png;base64,${brand.toString('base64')}`);

await mkdir(here('out/'), { recursive: true });
const output = here('out/landscape-preview.html');
await writeFile(output, html, 'utf8');
console.log(output.href);
