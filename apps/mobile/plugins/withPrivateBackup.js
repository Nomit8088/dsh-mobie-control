const { AndroidConfig, withAndroidManifest, withDangerousMod } = require("expo/config-plugins");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

// FCM can run before the first JS boot. Share the legacy *record name* with Android by digest,
// without evaluating the account client, reading any install data or renaming the existing record.
function retirementIndex() {
  const ts = require("typescript");
  const file = path.join(__dirname, "../src/agent/platform-account-wire.ts");
  const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
  const fields = source.statements.filter(ts.isVariableStatement).flatMap(s => s.declarationList.declarations)
    .filter(d => ts.isIdentifier(d.name) && d.name.text === "PLATFORM_RETIREMENT_STORAGE_KEY");
  const value = fields[0]?.initializer;
  if (fields.length !== 1 || !value || !ts.isStringLiteral(value) || !value.text.trim() || value.text.length > 200) {
    throw new Error("Missing or ambiguous platform retirement index");
  }
  return "sha256:" + createHash("sha256").update(value.text).digest("hex");
}

// Device-specific encrypted identities use dynamic SharedPreferences names. Android backup paths have no wildcards.
const domains = ["root", "file", "database", "sharedpref", "external", "device_root", "device_file", "device_database", "device_sharedpref"];
const excludes = domains.map((domain) => `    <exclude domain="${domain}" path="."/>`).join("\n");
const legacy = `<full-backup-content>\n${excludes}\n</full-backup-content>\n`;
// Some Android 12+ OEMs still run device transfer when allowBackup is false.
const modern = `<data-extraction-rules>
  <cloud-backup>
${excludes}
  </cloud-backup>
  <device-transfer>
${excludes}
  </device-transfer>
</data-extraction-rules>
`;

module.exports = function withPrivateBackup(config) {
  config = withAndroidManifest(config, (mod) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    application.$["android:allowBackup"] = "false";
    application.$["android:fullBackupContent"] = "@xml/cetus_backup_rules";
    application.$["android:dataExtractionRules"] = "@xml/cetus_data_extraction_rules";
    const name = "dev.dshmobile.nativemod.RETIREMENT_INDEX";
    application["meta-data"] = (application["meta-data"] ?? []).filter(entry => entry.$?.["android:name"] !== name);
    application["meta-data"].push({ $: { "android:name": name, "android:value": retirementIndex() } });
    return mod;
  });
  return withDangerousMod(config, ["android", async (mod) => {
    const dir = path.join(mod.modRequest.platformProjectRoot, "app", "src", "main", "res", "xml");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "cetus_backup_rules.xml"), legacy, "utf8");
    fs.writeFileSync(path.join(dir, "cetus_data_extraction_rules.xml"), modern, "utf8");
    return mod;
  }]);
};
