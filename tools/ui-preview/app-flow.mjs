import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { CODEX_COLORS } from '../../apps/mobile/src/ui/codex/palette.ts';

const here = (path) => new URL(path, import.meta.url);
const [template, script, fixture, brand, appConfig, markdown] = await Promise.all([
  readFile(here('app-flow.html'), 'utf8'),
  readFile(here('app-flow-runtime.js'), 'utf8'),
  readFile(here('app-flow-fixture.json'), 'utf8'),
  readFile(here('../../apps/mobile/assets/brand/whale-maid.png')),
  readFile(here('../../apps/mobile/app.json'), 'utf8'),
  readFile(here('../../apps/mobile/src/ui/codex/markdown.ts'), 'utf8'),
]);
const parser = stripTypeScriptTypes(markdown).replace(/^export /gm, '');
const previewScript = `const parseMarkdown = (() => {\n${parser}\nreturn parseMarkdown;\n})();\n${script}`;
const { version, android } = JSON.parse(appConfig).expo;
const colors = Object.entries(CODEX_COLORS).map(([scheme, values]) =>
  `.phone[data-scheme="${scheme}"] { ${Object.entries(values).map(([key, value]) => `--${key}: ${value};`).join(' ')} }`,
).join('\n');
const data = JSON.stringify({ ...JSON.parse(fixture), version, versionCode: android.versionCode }).replaceAll('<', '\\u003c');
const html = template
  .replace('/* APP_PALETTE */', () => colors)
  .replaceAll('APP_BRAND', () => `data:image/png;base64,${brand.toString('base64')}`)
  .replace('APP_FIXTURE', () => data)
  .replace('/* APP_SCRIPT */', () => previewScript.replace(/<\/script/gi, '<\\/script'));

await mkdir(here('out/'), { recursive: true });
const output = here('out/app-flow-preview.html');
await writeFile(output, html, 'utf8');
console.log(output.href);
