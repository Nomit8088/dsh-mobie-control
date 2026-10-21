/**
 * Public phone-side attachment surface.
 *
 * The UI composer imports the pickers / byte reader from `./picker.ts`
 * (`src/attachments/picker.ts`); the store and client import the pure limit and
 * chunk helpers from this barrel. `types.ts` stays the Lead-owned vocabulary.
 */
export * from "./types.ts";
export * from "./limits.ts";
export * from "./bytes.ts";
export {
  pickFromCamera,
  pickFromLibrary,
  pickFromFiles,
  readAttachmentBytes,
  type AttachmentPickInput,
  type AttachmentPickResult,
} from "./picker.ts";
