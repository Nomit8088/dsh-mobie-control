/** S1a ships only the ABIs built by the pinned embedded network SDK. */
const { withGradleProperties } = require("expo/config-plugins");

module.exports = function withTailnet(config) {
  return withGradleProperties(config, (mod) => {
    mod.modResults = mod.modResults.filter((entry) => entry.key !== "reactNativeArchitectures");
    mod.modResults.push({ type: "property", key: "reactNativeArchitectures", value: "arm64-v8a,x86_64" });
    return mod;
  });
};
