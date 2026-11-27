import { File } from "expo-file-system";
import { manipulateAsync, SaveFormat, type Action } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import { encodeBase64 } from "../preview/model.ts";
import { isValidAvatarDataUri } from "./appearance-identity.ts";

const AVATAR_ENCODE_STEPS: readonly { size: number; quality: number }[] = [
  { size: 160, quality: 0.8 },
  { size: 128, quality: 0.65 },
  { size: 96, quality: 0.55 },
];

function discardTempFile(uri: string): void {
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch {
    // Best-effort temp cache cleanup.
  }
}

export async function pickCustomAvatarImage(): Promise<
  { ok: true; dataUri: string } | { ok: false; cancelled?: true; error?: string }
> {
  try {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted && permission.canAskAgain === false) {
      return { ok: false, error: "需要相册权限才能选择头像，请在系统设置中开启" };
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      allowsEditing: true,
      aspect: [1, 1],
      quality: 1,
      exif: false,
    });
    if (result.canceled || !result.assets?.[0]) {
      return { ok: false, cancelled: true };
    }
    const asset = result.assets[0];

    for (const step of AVATAR_ENCODE_STEPS) {
      const actions: Action[] = [];
      if (asset.width > 0 && asset.height > 0 && asset.width !== asset.height) {
        const side = Math.min(asset.width, asset.height);
        actions.push({
          crop: {
            originX: Math.floor((asset.width - side) / 2),
            originY: Math.floor((asset.height - side) / 2),
            width: side,
            height: side,
          },
        });
      }
      actions.push({ resize: { width: step.size, height: step.size } });

      const encoded = await manipulateAsync(asset.uri, actions, {
        compress: step.quality,
        format: SaveFormat.JPEG,
        base64: true,
      });
      try {
        const b64 = encoded.base64 ?? encodeBase64(await new File(encoded.uri).bytes());
        const dataUri = `data:image/jpeg;base64,${b64}`;
        if (isValidAvatarDataUri(dataUri)) {
          return { ok: true, dataUri };
        }
      } finally {
        discardTempFile(encoded.uri);
      }
    }

    return { ok: false, error: "图片压缩后仍过大，请换一张更小的图片" };
  } catch {
    return { ok: false, error: "无法读取所选图片，请重试" };
  }
}
