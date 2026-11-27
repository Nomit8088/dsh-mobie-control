/**
 * Expo config plugin: allow cleartext HTTP ONLY for IPv4 loopback `127.0.0.1`
 * so the in-app Dev Preview WebView can reach its per-session native loopback
 * bridge on Android API 28+ release builds while keeping global cleartext
 * traffic strictly disabled (`cleartextTrafficPermitted="false"`).
 */
const { withAndroidManifest, withDangerousMod } = require("expo/config-plugins");
const fs = require("node:fs");
const path = require("node:path");

const NETWORK_SECURITY_CONFIG_XML = `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
    <base-config cleartextTrafficPermitted="false" />
    <domain-config cleartextTrafficPermitted="true">
        <domain includeSubdomains="false">127.0.0.1</domain>
    </domain-config>
</network-security-config>
`;

module.exports = function withLoopbackCleartext(config) {
  config = withAndroidManifest(config, (mod) => {
    const application = mod.modResults.manifest.application?.[0];
    if (!application) throw new Error("manifest has no <application> element");
    application.$ = application.$ ?? {};
    application.$["android:networkSecurityConfig"] = "@xml/cetus_network_security_config";
    return mod;
  });

  config = withDangerousMod(config, [
    "android",
    async (mod) => {
      const resXml = path.join(mod.modRequest.platformProjectRoot, "app", "src", "main", "res", "xml");
      fs.mkdirSync(resXml, { recursive: true });
      fs.writeFileSync(path.join(resXml, "cetus_network_security_config.xml"), NETWORK_SECURITY_CONFIG_XML, "utf8");
      return mod;
    },
  ]);

  return config;
};
