// Metro config for the pnpm monorepo: watch the workspace root and resolve
// hoisted + package-local node_modules (Expo docs: monorepo setup).
const { getDefaultConfig } = require("expo/metro-config");
const path = require("node:path");

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, "../..");

const config = getDefaultConfig(projectRoot);
config.watchFolders = [workspaceRoot];
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, "node_modules"),
  path.resolve(workspaceRoot, "node_modules"),
];
// The shared protocol package uses explicit `.ts` import specifiers so that
// Node's type stripping can load it directly; Metro must treat them as source.
config.resolver.sourceExts = Array.from(new Set([...(config.resolver.sourceExts ?? []), "ts", "tsx"]));

module.exports = config;
