#!/usr/bin/env node
/** Check local Markdown destinations in maintained and archived repository documents. */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

export function markdownLinks(text) {
  const links = [];
  let fence;
  for (const [index, original] of text.split(/\r?\n/).entries()) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(original);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = undefined;
      continue;
    }
    if (fence) continue;
    const line = original.replace(/(`+)(.*?)\1/g, '');
    for (const match of line.matchAll(/!?\[[^\]\n]*\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+['"][^\n]*?['"])?\s*\)/g)) {
      links.push({ destination: match[1] ?? match[2], line: index + 1 });
    }
    const reference = /^\s*\[[^\]]+\]:\s*(?:<([^>]+)>|(\S+))/.exec(line);
    if (reference) links.push({ destination: reference[1] ?? reference[2], line: index + 1 });
    for (const match of line.matchAll(/\b(?:href|src)=["']([^"']+)["']/g)) links.push({ destination: match[1], line: index + 1 });
  }
  return links;
}

export function localTarget(file, destination, root) {
  if (/^(?:[a-z][\w+.-]*:|#|\/\/)/i.test(destination)) return null;
  const encoded = destination.split(/[?#]/, 1)[0];
  if (!encoded) return null;
  let path;
  try { path = decodeURIComponent(encoded); } catch { return { error: 'invalid URL encoding' }; }
  return { path: path.startsWith('/') ? resolve(root, '.' + path) : resolve(dirname(file), path) };
}

export function checkDocuments(root, files) {
  const errors = [];
  let checkedLinks = 0;
  for (const file of files) {
    if (!existsSync(file)) continue; // git ls-files also reports staged deletions.
    for (const link of markdownLinks(readFileSync(file, 'utf8'))) {
      const target = localTarget(file, link.destination, root);
      if (!target) continue;
      checkedLinks++;
      if (target.error || !existsSync(target.path)) errors.push({ file: relative(root, file).replaceAll('\\', '/'), line: link.line, destination: link.destination, reason: target.error ?? 'target missing' });
    }
  }
  return { documents: files.filter(existsSync).length, checkedLinks, errors };
}

export function main(root = process.cwd()) {
  const listed = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', '*.md'], { cwd: root, encoding: 'utf8' });
  const files = [...new Set(listed.split('\0').filter(Boolean))]
    .filter(file => !file.startsWith('.verify-smoke/') && !file.startsWith('.tmp/'))
    .map(file => resolve(root, file));
  const result = checkDocuments(root, files);
  const catalogPath = resolve(root, 'docs/archive/catalog.json');
  if (existsSync(catalogPath)) {
    for (const item of JSON.parse(readFileSync(catalogPath, 'utf8')).documents) {
      if (!existsSync(resolve(root, item.to))) result.errors.push({ file: 'docs/archive/catalog.json', line: 1, destination: item.to, reason: 'migration destination missing' });
    }
  }
  for (const item of result.errors) console.error(`${item.file}:${item.line}: ${item.destination} (${item.reason})`);
  console.log(`Documentation: ${result.documents} Markdown files, ${result.checkedLinks} local links, ${result.errors.length} errors. External URLs and heading anchors are not checked.`);
  return result.errors.length ? 1 : 0;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
