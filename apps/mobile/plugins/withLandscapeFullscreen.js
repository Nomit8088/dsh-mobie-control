const { withMainActivity } = require("expo/config-plugins");

const BEGIN = "// @generated begin cetus-landscape-fullscreen";
const END = "// @generated end cetus-landscape-fullscreen";

function injectLandscapeFullscreen(contents, language) {
  if (language !== "kt") {
    throw new Error(`withLandscapeFullscreen: unsupported MainActivity language ${language}`);
  }
  const clean = contents.replace(
    /^[\t ]*\/\/ @generated begin cetus-landscape-fullscreen\r?\n[\s\S]*?^[\t ]*\/\/ @generated end cetus-landscape-fullscreen\r?\n?/gm,
    "",
  );
  if (clean.includes(BEGIN) || clean.includes(END)) {
    throw new Error("withLandscapeFullscreen: incomplete generated MainActivity block");
  }
  const classAnchor = /(^class MainActivity\s*:\s*ReactActivity\(\)\s*\{[^\S\r\n]*\r?\n)/m;
  const createAnchor = /(^[\t ]*super\.onCreate\(null\)[^\S\r\n]*\r?\n)/m;
  if (!classAnchor.test(clean) || !createAnchor.test(clean)) {
    throw new Error("withLandscapeFullscreen: cannot find the Expo MainActivity startup anchors");
  }
  const newline = clean.includes("\r\n") ? "\r\n" : "\n";
  const lifecycle = [
    `  ${BEGIN}`,
    "  private val cetusSystemBars = dev.dshmobile.nativemod.CetusSystemBars(this)",
    "",
    "  override fun onConfigurationChanged(newConfig: android.content.res.Configuration) {",
    "    super.onConfigurationChanged(newConfig)",
    "    cetusSystemBars.update()",
    "  }",
    "",
    "  override fun onWindowFocusChanged(hasFocus: Boolean) {",
    "    super.onWindowFocusChanged(hasFocus)",
    "    if (hasFocus) cetusSystemBars.update()",
    "  }",
    "",
    "  override fun onDestroy() {",
    "    cetusSystemBars.close()",
    "    super.onDestroy()",
    "  }",
    `  ${END}`,
    "",
  ].join(newline);
  const startup = [
    `    ${BEGIN}`,
    "    cetusSystemBars.start(reactHost)",
    `    ${END}`,
    "",
  ].join(newline);
  return clean.replace(classAnchor, (match) => match + lifecycle)
    .replace(createAnchor, (match) => match + startup);
}

module.exports = function withLandscapeFullscreen(config) {
  return withMainActivity(config, (mod) => {
    mod.modResults.contents = injectLandscapeFullscreen(mod.modResults.contents, mod.modResults.language);
    return mod;
  });
};
module.exports.injectLandscapeFullscreen = injectLandscapeFullscreen;
