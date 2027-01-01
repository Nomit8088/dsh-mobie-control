import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import type { BotContextV1 } from "@dsh-mobile/protocol";
import { platformGenerationMatches } from "../../contracts/platform-transport.ts";
import { useAppStore, useAppStoreApi } from "../../store/AppStoreProvider.tsx";
import { botHomeKey, type BotHomeTarget } from "../../store/bot-home-tasks.ts";
import type { HomeTask } from "../../store/home-tasks.ts";
import { DEFAULT_NOTIFICATION_PREFS } from "../../store/notification-prefs.ts";
import { emptyComputers, instanceAvailability, noComputersSubscription } from "../../store/platform-computers.ts";
import { useHomeTasks } from "../hooks/useHomeTasks.ts";
import { useScreenInsets } from "../hooks/useScreenInsets.ts";
import { GlobalInboxSheet } from "./GlobalInboxSheet.tsx";

type Props = {
  nodeId: string;
  botId: string;
  initialBucket?: "todo";
  suspended?: boolean;
  onLocated: (value: { target: BotHomeTarget; context: BotContextV1 }) => void;
  onClose: () => void;
};

const noSubscription = () => () => {};

/** The drawer reads via independent leases. Opening a row rechecks its original target. */
export function ChatTaskInbox({ nodeId, botId, initialBucket, suspended, onLocated, onClose }: Props) {
  const store = useAppStoreApi();
  const { platformAccount: client, platformBusiness: business, platformOverlay: overlay, platformComputers: computers,
    workbenchAvailability, notificationPrefs, botStore } = useAppStore(state => state.deps);
  const directory = useSyncExternalStore(computers?.subscribe ?? noComputersSubscription, computers?.getSnapshot ?? emptyComputers);
  const hasWorkbench = useSyncExternalStore(workbenchAvailability?.subscribe ?? noSubscription, workbenchAvailability?.getSnapshot ?? (() => false));
  const prefs = useSyncExternalStore(notificationPrefs?.subscribe ?? noSubscription, notificationPrefs?.getSnapshot ?? (() => DEFAULT_NOTIFICATION_PREFS));
  const offline = useSyncExternalStore(business?.defaultNetwork?.subscribe ?? noSubscription,
    () => business?.defaultNetwork?.getSnapshot() === "offline");
  const entry = useSyncExternalStore(botStore?.subscribe ?? noSubscription,
    () => botStore?.getSnapshot().bots.find(row => row.nodeId === nodeId && row.bot.botId === botId));
  const insets = useScreenInsets();
  const registrationId = hasWorkbench ? overlay?.getReadyRegistrationId() : null;
  const session = client?.getAuthorizedSession();
  const tasks = useHomeTasks({ enabled: !!session && !!entry && !offline && !suspended, hasWorkbench, registrationId,
    epoch: computers?.getRegistration()?.epoch, directory, business, botStore, accountId: session?.accountId ?? "", client, unread: prefs.unread });
  const currentItems = useRef(tasks.snapshot.items);
  currentItems.current = tasks.snapshot.items;
  const opening = useRef<AbortController | null>(null);
  const [openingKey, setOpeningKey] = useState<string | null>(null);
  const cancel = () => { opening.current?.abort(); opening.current = null; };
  const close = () => { cancel(); onClose(); };
  useEffect(() => cancel, [nodeId, botId, session?.loginSessionId, registrationId, entry?.grantEpoch]);
  const open = async (item: HomeTask, presentation?: "sheet" | "full", group?: boolean) => {
    if (!client || !session || !botStore || opening.current || offline || suspended) return;
    const routes = store.getState().routes;
    const route = routes.at(-1);
    if (route?.name !== "bot_chat" || route.nodeId !== nodeId || route.botId !== botId) return;
    const generation = client.currentGeneration();
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && AppState.currentState === "active"
      && routes === store.getState().routes && platformGenerationMatches(generation, client.currentGeneration());
    const unavailable = () => {
      if (!current()) return;
      tasks.requestRefresh();
      store.getState().showToast("此事项已变化，请刷新后重新选择", "warn");
    };
    if (!current() || !currentItems.current.includes(item)
      || (item.expiresAt !== undefined && item.expiresAt <= client.sampleTrustedTime().now)) return unavailable();
    const { origin } = item;
    opening.current = controller;
    setOpeningKey(item.key);
    try {
      if (origin.kind === "bot") {
        if (!botStore.prepareHomeTask(item, presentation, group)) return unavailable();
        if (origin.nodeId !== nodeId || origin.botId !== botId) {
          const personalScope = botStore.findPersonalBot(origin.nodeId, origin.botId) ? botStore.getSnapshot().personal.scope ?? undefined : undefined;
          store.getState().navigate({ name: "bot_chat", nodeId: origin.nodeId, botId: origin.botId, personalScope });
        } else {
          const target = botStore.takeHomeTask(nodeId, botId);
          if (!target || !await botStore.locateHomeTask(target, controller.signal)) return unavailable();
          const context = botStore.getSnapshot().active?.context;
          if (!current() || !context || context.botId !== botId || context.nodeId !== nodeId) return unavailable();
          if ((target.link.kind === "dispatch" || (target.link.kind === "preview" && target.link.state === "waiting")) && target.presentation) {
            onLocated({ target: { ...target, returnToInbox: true }, context });
            return;
          }
          onLocated({ target, context });
        }
      } else {
        const host = computers?.getSnapshot().rows?.find(row => row.hostId === origin.hostId);
        const authorized = () => current() && !!registrationId && overlay?.getReadyRegistrationId() === registrationId
          && workbenchAvailability?.getSnapshot() === true && !computers?.getSnapshot().denied.has(origin.hostId);
        if (!business || !registrationId || !host || !instanceAvailability(host, session.accountId).connect || !authorized()) return unavailable();
        const result = await business.openHostSession({ ...origin, registrationId, displayName: host.displayName || item.source }, authorized);
        if (!result.ok || !authorized()) return unavailable();
        store.getState().navigate({ name: "home" });
      }
      close();
    } catch { unavailable(); }
    finally {
      if (opening.current === controller) { opening.current = null; setOpeningKey(null); }
    }
  };
  return <GlobalInboxSheet visible={!suspended} bottomInset={insets.bottom} botOnly={!hasWorkbench} offline={offline}
    initialFilter={entry ? botHomeKey(entry) : "bot:unavailable"} initialBucket={initialBucket}
    snapshot={tasks.snapshot} busy={tasks.busy} openingKey={openingKey} onDetailChange={tasks.onDetailChange}
    onOpenItem={open} onRefresh={tasks.requestRefresh} onClose={close} />;
}
