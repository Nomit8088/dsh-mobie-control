import { randomUUID } from "expo-crypto";
import { Directory, File, FileMode, Paths, type FileHandle } from "expo-file-system";
import { resourceMime } from "../../preview/model.ts";
import type { PersonalClient } from "../access.ts";
import type { PersonalDestination } from "./files.ts";

// Android's private file handle stays usable after unlink. No payload is written while a name exists.
function anonymousStage(): FileHandle {
  const file = new File(Paths.cache, `cetus-${randomUUID()}`);
  file.create({ overwrite: false });
  let handle: FileHandle | undefined;
  try {
    handle = file.open(FileMode.ReadWrite);
    file.delete();
    if (file.exists || handle.size !== 0 || handle.offset !== 0) throw new Error("file/staging-failed");
    return handle;
  } catch (error) {
    if (handle) handle.close();
    else if (file.exists) file.delete();
    throw error;
  }
}

export async function choosePersonalDestination(client: PersonalClient, name: string): Promise<PersonalDestination> {
  client.check();
  const tree = await client.native.pickPersonalExportDirectory?.(client.binding.keyRef, client.connectionId);
  client.check();
  if (!tree || !/^content:\/\/[^/@?#]+\/tree\/[^/?#]+$/.test(tree)) throw new Error("file/invalid-destination");
  const directory = new Directory(tree);
  if (directory.uri.replace(/\/$/, "") !== tree) throw new Error("file/invalid-destination");
  const prefix = `${tree}/document/`;
  return {
    stage: anonymousStage,
    create() {
      client.check();
      try {
        const output = directory.createFile(name, resourceMime(name));
        const uri = output.uri;
        const child = uri.slice(prefix.length);
        // File.delete can recurse for a directory. Only touch this exact new single document.
        if (!uri.startsWith(prefix) || !/^[^/?#]+$/.test(child) || decodeURIComponent(child) === decodeURIComponent(tree.slice(tree.lastIndexOf("/") + 1))
          || !output.exists || output.size !== 0) throw new Error("file/invalid-destination");
        return {
          open() { client.check(); return output.open(FileMode.WriteOnly); },
          delete() {
            if (output.uri !== uri || !output.exists) throw new Error("file/cleanup-unknown");
            output.delete();
          },
        };
      } catch { throw new Error("file/cleanup-unknown"); }
    },
  };
}
