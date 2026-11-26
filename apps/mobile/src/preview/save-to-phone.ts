import { Directory } from "expo-file-system";

export async function saveBytesToPhone(rawName: string, bytes: Uint8Array, mimeType: string, guard: () => boolean): Promise<boolean> {
  const directory = await Directory.pickDirectoryAsync();
  if (!guard()) return false;
  const name = rawName.replace(/[\\/]/g, "_").replace(/[\u0000-\u001f\u007f]/g, "_").slice(0, 180);
  if (!name.trim() || name === "." || name === "..") throw new Error("Invalid file name");
  const file = directory.createFile(name, mimeType);
  try { file.write(bytes); }
  catch (error) { if (file.exists) file.delete(); throw error; }
  return true;
}
