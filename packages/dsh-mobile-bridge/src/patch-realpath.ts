import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

if (typeof fs.realpathSync.native === "function") {
  const native = fs.realpathSync.native;
  const replacement = function (...args: [fs.PathLike, fs.EncodingOption?]): string {
    return native(...args) as string;
  };
  (replacement as unknown as { native: typeof native }).native = native;
  fs.realpathSync = replacement as unknown as typeof fs.realpathSync;
  syncBuiltinESMExports();
}
