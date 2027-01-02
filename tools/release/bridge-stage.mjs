// Build an installable Git subdirectory without a workspace or install-time build scripts.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { findPackageJSON } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import ts from 'typescript';
import { inspectModule, MODULES } from './module-release.mjs';
import { BRIDGE_RELEASE_DSH } from '../../packages/mobile-protocol/src/release-manifest.ts';

const internal = '@dsh-mobile/protocol';
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

// Emit imports for the private protocol inside this package. This includes dynamic import()
// and declaration files. Never rewrite already built lib files or edit workspace sources.
function privateImports(context) {
  const visit = (node, parent) => {
    if (ts.isStringLiteral(node) && (node.text === internal || node.text.startsWith(internal + '/'))
        && (parent.moduleSpecifier === node || ts.isLiteralTypeNode(parent)
          || (ts.isCallExpression(parent) && parent.expression.kind === ts.SyntaxKind.ImportKeyword))) {
      return context.factory.createStringLiteral('#protocol' + node.text.slice(internal.length));
    }
    return ts.visitEachChild(node, child => visit(child, node), context);
  };
  return file => ts.visitNode(file, visit);
}

function compile(source, outDir, protocol) {
  const config = join(source, 'tsconfig.build.json');
  const options = { outDir, noEmitOnError: true };
  if (protocol) options.paths = { [internal]: [join(protocol, 'index.d.ts')], [`${internal}/*`]: [join(protocol, '*.d.ts')] };
  const parsed = ts.getParsedCommandLineOfConfigFile(config, options, {
    ...ts.sys, onUnRecoverableConfigFileDiagnostic: error => { throw new Error(ts.flattenDiagnosticMessageText(error.messageText, '\n')); },
  });
  const program = ts.createProgram(parsed.fileNames, parsed.options);
  const result = program.emit(undefined, (path, data) => {
    if (relative(outDir, path).startsWith('..') || !/\.(js|d\.ts)$/.test(path)) throw new Error(`Unexpected output ${path}`);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data, { flag: 'wx' });
  }, undefined, false, protocol ? { before: [privateImports], afterDeclarations: [privateImports] } : undefined);
  if (parsed.errors.length || result.emitSkipped) {
    throw new Error(ts.formatDiagnostics([...parsed.errors, ...result.diagnostics], {
      getCanonicalFileName: path => path, getCurrentDirectory: ts.sys.getCurrentDirectory, getNewLine: () => '\n',
    }) || 'Bridge build did not emit files');
  }
}

export function stageBridge(outDir, root = resolve(import.meta.dirname, '../..'), options = {}) {
  const status = inspectModule(root, 'bridge');
  if (!status.ok) throw new Error(status.errors.join('\n'));
  const bridge = join(root, MODULES.bridge.dir);
  const shared = join(root, 'packages/mobile-protocol');
  const meta = join(bridge, 'package.json');
  const pkg = read(meta);
  if (pkg.engines?.dsh !== BRIDGE_RELEASE_DSH) throw new Error(`Expected engines.dsh ${BRIDGE_RELEASE_DSH}`);
  const protocol = read(join(shared, 'package.json'));
  if (pkg.dependencies[internal] !== 'workspace:*' || protocol.name !== internal || Object.keys(protocol.dependencies ?? {}).length) {
    throw new Error('Unexpected Bridge protocol dependency graph');
  }
  delete pkg.dependencies[internal];
  delete pkg.scripts;
  delete pkg.exports['./src/*'];
  pkg.imports = { '#protocol': './lib/protocol/index.js', '#protocol/*': './lib/protocol/*.js' };
  // Resolve only direct production dependencies from the frozen workspace installation.
  for (const id of Object.keys(pkg.dependencies)) {
    const dep = read(findPackageJSON(id, meta));
    if (dep.name !== id || !stable.test(dep.version)) throw new Error(`Unresolved runtime dependency ${id}`);
    pkg.dependencies[id] = dep.version;
  }
  const out = resolve(outDir);
  mkdirSync(out);
  const lib = join(out, 'lib');
  const embedded = join(lib, 'protocol');
  compile(shared, embedded);
  compile(bridge, lib, embedded);
  mkdirSync(join(out, 'client'));
  for (const file of ['client/index.js', 'cordis.patch.yml']) {
    writeFileSync(join(out, file), readFileSync(join(bridge, file)), { flag: 'wx' });
  }
  let bundledIroh = false;
  if (options.includeIrohNative) {
    const irohRoot = join(root, 'packages/cetus-iroh');
    const triple = `${process.platform}-${process.arch}`;
    const addonName = `cetus_iroh.${triple}.node`;
    const addonPath = join(irohRoot, 'native', addonName);
    if (!existsSync(addonPath)) {
      throw new Error(`--include-iroh-native requested but missing ${addonPath}`);
    }
    mkdirSync(join(out, 'cetus-iroh', 'native'), { recursive: true });
    for (const file of ['index.mjs', 'index.d.ts']) {
      writeFileSync(join(out, 'cetus-iroh', file), readFileSync(join(irohRoot, file)), { flag: 'wx' });
    }
    writeFileSync(join(out, 'cetus-iroh', 'native', addonName), readFileSync(addonPath), { flag: 'wx' });
    pkg.files = Array.isArray(pkg.files) ? [...new Set([...pkg.files, 'cetus-iroh/**'])] : ['lib/**', 'client/**', 'cordis.patch.yml', 'cetus-iroh/**'];
    bundledIroh = true;
  }
  // A failed build must never leave an installable package manifest.
  writeFileSync(join(out, 'package.json'), JSON.stringify(pkg, null, 2) + '\n', { flag: 'wx' });
  return { directory: out, name: pkg.name, version: pkg.version, dsh: pkg.engines.dsh, ...(bundledIroh ? { irohNative: `${process.platform}-${process.arch}` } : {}) };
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { 'out-dir': { type: 'string' }, 'include-iroh-native': { type: 'boolean' } } });
    if (!values['out-dir']) throw new Error('Specify a new --out-dir for the Bridge package');
    console.log(JSON.stringify(stageBridge(values['out-dir'], undefined, { includeIrohNative: Boolean(values['include-iroh-native']) })));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
