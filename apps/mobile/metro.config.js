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
  path.resolve(workspaceRoot, "node_modules/.pnpm/node_modules"),
];
/*
 * pnpm on Windows leaves `.ignored*` junction trees behind inside `node_modules`
 * (a directory plus one junction per package). Metro's file map treats those as
 * ordinary folders and throws
 *   TreeFS: Failed to make parent directory entry for node_modules\.ignored_x\…
 * as soon as one changes, killing the dev server. They are duplicates of the
 * real links, so keep them out of the watcher entirely.
 */
config.resolver.blockList = [
  ...(Array.isArray(config.resolver.blockList)
    ? config.resolver.blockList
    : config.resolver.blockList === undefined
      ? []
      : [config.resolver.blockList]),
  /[\\/]node_modules[\\/]\.ignored/,
];
// The shared protocol package uses explicit `.ts` import specifiers so that
// Node's type stripping can load it directly; Metro must treat them as source.
config.resolver.sourceExts = Array.from(new Set([...(config.resolver.sourceExts ?? []), "ts", "tsx"]));

const defaultResolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  try {
    if (defaultResolveRequest) {
      return defaultResolveRequest(context, moduleName, platform);
    }
    return context.resolveRequest(context, moduleName, platform);
  } catch (error) {
    try {
      const originDir = context.originModulePath ? path.dirname(context.originModulePath) : projectRoot;
      const resolved = require.resolve(moduleName, {
        paths: [originDir, projectRoot, workspaceRoot, path.resolve(workspaceRoot, "node_modules/.pnpm/node_modules")],
      });
      return {
        filePath: resolved,
        type: "sourceFile",
      };
    } catch {
      throw error;
    }
  }
};

module.exports = config;
