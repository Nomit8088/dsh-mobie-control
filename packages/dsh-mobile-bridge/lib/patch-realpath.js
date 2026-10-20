import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
if (typeof fs.realpathSync.native === "function") {
    const native = fs.realpathSync.native;
    const replacement = function (...args) {
        return native(...args);
    };
    replacement.native = native;
    fs.realpathSync = replacement;
    syncBuiltinESMExports();
}
