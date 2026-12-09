/**
 * A person's avatar: an uploaded picture, a built-in Bot portrait or the name initial. A small crown on the
 * top-right corner marks people, so a person who picked a Bot portrait still reads apart from the Bots.
 */
import { useEffect, useSyncExternalStore } from "react";
import { Image, Text, View } from "react-native";
import type { PlatformAvatar } from "@dsh-mobile/protocol";

import type { PlatformAccountClient } from "../../agent/platform-account.ts";
import { botAvatarPreset } from "../../theme/appearance-identity.ts";
import { AvatarPortrait } from "../brand/AvatarPortrait.tsx";
import { text } from "./Primitives.tsx";
import { useCodexColors, useCodexFonts } from "./tokens.ts";

export const USER_CROWN_COLOR = "#F59E0B";

export function UserAvatar({ avatar, name, size = 34, crown = true }: {
  avatar: PlatformAvatar | null | undefined;
  name: string;
  size?: number;
  crown?: boolean;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const round = { width: size, height: size, borderRadius: size / 2 };
  let face;
  if (avatar?.kind === "image") {
    face = <Image source={{ uri: avatar.dataUri }} accessible={false} resizeMode="cover" style={round} />;
  } else if (avatar?.kind === "preset") {
    face = <AvatarPortrait preset={botAvatarPreset(avatar.preset)} size={size} />;
  } else {
    face = <View style={[round, { alignItems: "center", justifyContent: "center", backgroundColor: colors.bgPill }]}>
      <Text style={text(Math.max(fonts.tiny, Math.round(size * 0.4)), { color: colors.text, weight: "700" })}>
        {Array.from(name.trim())[0] ?? "?"}
      </Text>
    </View>;
  }
  const badge = Math.max(14, Math.round(size * 0.42));
  return <View importantForAccessibility="no-hide-descendants" style={{ width: size, height: size, flexShrink: 0 }}>
    {face}
    {crown ? <View style={{ position: "absolute", top: -Math.round(badge * 0.3), right: -Math.round(badge * 0.3),
      width: badge, height: badge, borderRadius: badge / 2, borderWidth: 1.5, borderColor: colors.bg,
      backgroundColor: USER_CROWN_COLOR, alignItems: "center", justifyContent: "center" }}>
      <Text allowFontScaling={false} style={text(Math.round(badge * 0.62), { color: "#FFFFFF", weight: "800", includeFontPadding: false })}>♛</Text>
    </View> : null}
  </View>;
}

/**
 * The cached avatar of one account, read from the platform on first use. `undefined` while unknown,
 * `null` when the account has none or is not visible to this login.
 */
export function useAccountAvatar(
  client: Pick<PlatformAccountClient, "subscribeAvatars" | "getAccountAvatar" | "ensureAccountAvatar"> | undefined,
  accountId: string | null | undefined,
): PlatformAvatar | null | undefined {
  const view = useSyncExternalStore(
    client?.subscribeAvatars ?? noSubscribe,
    () => (client && accountId ? client.getAccountAvatar(accountId) : undefined),
  );
  useEffect(() => {
    if (client && accountId) void client.ensureAccountAvatar(accountId);
  }, [client, accountId]);
  return view?.avatar;
}

const noSubscribe = () => () => {};
