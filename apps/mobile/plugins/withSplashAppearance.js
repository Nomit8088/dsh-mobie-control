/**
 * Restore the saved app appearance before React/Activity startup. Android's native
 * project is generated; keep this hook here so clean and repeated prebuilds agree.
 */
const { withMainApplication } = require("expo/config-plugins");

const BEGIN = "// @generated begin dsh-splash-appearance";
const END = "// @generated end dsh-splash-appearance";

function injectSplashAppearance(contents, language) {
  if (language !== "kt" && language !== "java") {
    throw new Error(`withSplashAppearance: unsupported MainApplication language ${language}`);
  }
  // Replace our own block on every pass, including when the plugin changes.
  const clean = contents.replace(
    /^[\t ]*\/\/ @generated begin dsh-splash-appearance\r?\n[\s\S]*?^[\t ]*\/\/ @generated end dsh-splash-appearance\r?\n?/gm,
    "",
  );
  if (clean.includes(BEGIN) || clean.includes(END)) {
    throw new Error("withSplashAppearance: incomplete generated startup block");
  }
  const anchor = /((?:override\s+fun\s+onCreate\s*\(\s*\)|(?:public\s+)?void\s+onCreate\s*\(\s*\))\s*\{\s*\r?\n[\t ]*super\.onCreate\(\);?[^\S\r\n]*\r?\n)/;
  if (!anchor.test(clean)) {
    throw new Error("withSplashAppearance: cannot find MainApplication.onCreate/super.onCreate startup anchor");
  }
  const newline = clean.includes("\r\n") ? "\r\n" : "\n";
  const block = [
    `    ${BEGIN}`,
    `    dev.dshmobile.nativemod.SplashAppearance.restore(this)${language === "java" ? ";" : ""}`,
    `    ${END}`,
    "",
  ].join(newline);
  return clean.replace(anchor, (match) => match + block);
}

module.exports = function withSplashAppearance(config) {
  return withMainApplication(config, (mod) => {
    mod.modResults.contents = injectSplashAppearance(mod.modResults.contents, mod.modResults.language);
    return mod;
  });
};

// Pure transform exported for independent tests; no prebuild or generated files needed.
module.exports.injectSplashAppearance = injectSplashAppearance;
