import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";

export interface ForbiddenImportMatch {
  readonly file: string;
  readonly line: number;
  readonly specifier: string;
  readonly reason: string;
}

const SCANNABLE_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs"]);
const IGNORED_DIRS = new Set(["node_modules", ".git", "dist", "coverage"]);

/**
 * Matches static ESM import/export specifiers, side-effect imports, dynamic `import()`,
 * and CommonJS `require()` calls whose string literal specifier targets a Mastra
 * Enterprise Edition (`*\/ee`, `*\/ee/*`, `@mastra/ee*`, or `@mastra/*-ee`) path.
 */
const IMPORT_SPECIFIER_PATTERNS: readonly RegExp[] = [
  /\b(?:import|export)\s+(?:type\s+)?[\s\S]*?\bfrom\s*["']([^"'\n]+)["']/g,
  /\bimport\s*["']([^"'\n]+)["']/g,
  /\bimport\s*\(\s*["']([^"'\n]+)["']\s*\)/g,
  /\brequire\s*\(\s*["']([^"'\n]+)["']\s*\)/g,
];

export function isForbiddenMastraEeSpecifier(specifier: string): boolean {
  const normalized = specifier.trim();
  if (!normalized) return false;
  // Block any @mastra/* subpath containing an `/ee` segment (e.g. `@mastra/core/auth/ee`, `@mastra/editor/ee/foo`)
  // as well as any standalone `@mastra/ee*` or `@mastra/*-ee` package.
  if (/^@mastra\/(?:ee(?:$|\/|-)|[^/\s]+-ee(?:$|\/))/.test(normalized)) {
    return true;
  }
  if (/^@mastra\/[^/\s]+(?:\/[^/\s]+)*\/ee(?:$|\/)/.test(normalized)) {
    return true;
  }
  // Defense in depth: also block relative or other package subpaths ending in `/ee` or `/ee/...` when referencing mastra.
  if (/(?:^|\/)mastra(?:\/[^/\s]+)*\/ee(?:$|\/)/i.test(normalized)) {
    return true;
  }
  return false;
}

function lineNumberAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}

export function scanSourceForForbiddenEeImports(
  source: string,
  fileLabel: string,
): ForbiddenImportMatch[] {
  const matches: ForbiddenImportMatch[] = [];
  const seen = new Set<string>();

  for (const pattern of IMPORT_SPECIFIER_PATTERNS) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(source)) !== null) {
      const specifier = match[1];
      if (!specifier || !isForbiddenMastraEeSpecifier(specifier)) continue;
      const line = lineNumberAt(source, match.index);
      const key = `${line}:${specifier}`;
      if (seen.has(key)) continue;
      seen.add(key);
      matches.push({
        file: fileLabel,
        line,
        specifier,
        reason: "Mastra Enterprise Edition (*/ee) import is forbidden by license policy",
      });
    }
  }

  return matches;
}

export function scanPackageJsonForForbiddenEeDeps(
  packageJsonText: string,
  fileLabel: string,
): ForbiddenImportMatch[] {
  const parsed = JSON.parse(packageJsonText) as Record<string, unknown>;
  const sections = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"] as const;
  const matches: ForbiddenImportMatch[] = [];

  for (const section of sections) {
    const map = parsed[section];
    if (!map || typeof map !== "object") continue;
    for (const pkgName of Object.keys(map as Record<string, unknown>)) {
      if (isForbiddenMastraEeSpecifier(pkgName)) {
        matches.push({
          file: fileLabel,
          line: 1,
          specifier: pkgName,
          reason: `Mastra Enterprise Edition dependency in ${section} is forbidden by license policy`,
        });
      }
    }
  }

  return matches;
}

function walkFiles(dir: string, out: string[]): void {
  const entries = readdirSync(dir);
  for (const entry of entries) {
    if (IGNORED_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      walkFiles(full, out);
    } else if (stat.isFile() && SCANNABLE_EXTENSIONS.has(extname(entry))) {
      out.push(full);
    }
  }
}

export function scanPackageForForbiddenEeImports(packageRootDir: string): ForbiddenImportMatch[] {
  const matches: ForbiddenImportMatch[] = [];
  const pkgJsonPath = join(packageRootDir, "package.json");
  try {
    const pkgText = readFileSync(pkgJsonPath, "utf8");
    matches.push(...scanPackageJsonForForbiddenEeDeps(pkgText, "package.json"));
  } catch {
    // Allow callers scanning a sub-directory without package.json.
  }

  const files: string[] = [];
  walkFiles(packageRootDir, files);
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    const rel = relative(packageRootDir, file);
    matches.push(...scanSourceForForbiddenEeImports(source, rel));
  }
  return matches;
}
