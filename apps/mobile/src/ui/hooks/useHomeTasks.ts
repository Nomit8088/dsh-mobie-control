import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { PlatformAccountClient } from "../../agent/platform-account.ts";
import type { BotStore } from "../../store/bot-store.ts";
import { HomeHostReads, homeHosts, homeTaskSnapshot, hostTaskSource, mergeActiveOverview, taskProgress,
  type HomeTask, type HomeTaskSource, type Overview } from "../../store/home-tasks.ts";
import { activeHostOverview, type PlatformBusinessStore, type PlatformHostOverviewRunningItem } from "../../store/platform-business.ts";
import { hostTargetKey, type NotificationPrefsState } from "../../store/notification-prefs.ts";
import type { PlatformComputersSnapshot } from "../../store/platform-computers.ts";

const empty = new Map<string, Overview>();
const noSubscription = () => () => {};
const emptySources: readonly HomeTaskSource[] = [];
const unavailableBots: readonly HomeTaskSource[] = [{ key: "bot:directory", label: "Bots", status: "unavailable", items: [] }];

export function useHomeTasks({ enabled, hasWorkbench, registrationId, epoch, directory, business, botStore, accountId, client, unread }: {
  enabled: boolean; hasWorkbench: boolean; registrationId?: string | null; epoch?: number; directory: PlatformComputersSnapshot;
  business?: PlatformBusinessStore; botStore?: BotStore; accountId: string; client?: PlatformAccountClient; unread: NotificationPrefsState["unread"];
}) {
  const live = useSyncExternalStore(business?.subscribe ?? noSubscription, () => enabled && hasWorkbench ? business?.getSnapshot() : undefined);
  const [generation, refresh] = useState(0);
  const requestRefresh = useCallback(() => refresh(value => value + 1), []);
  const [clock, tick] = useState(0);
  const [hosts, setHosts] = useState<{ reader: HomeHostReads; rows: ReadonlyMap<string, Overview>; busy: boolean }>();
  const [bots, setBots] = useState<{ scope: string; sources: readonly HomeTaskSource[]; busy: boolean }>();
  const [detail, setDetail] = useState<{ key: string; updatedAt: number; value: PlatformHostOverviewRunningItem }>();
  const detailRead = useRef<{ controller: AbortController; hostId: string; sessionId: string } | null>(null);
  const order = useRef(new Map<string, number>());
  const available = useMemo(() => hasWorkbench ? homeHosts(directory, accountId) : [], [directory, accountId, hasWorkbench]);
  const permissions = JSON.stringify(available.map(row => row.revision).sort());
  const reader = useMemo(() => {
    if (!enabled || !hasWorkbench || !business || !registrationId || directory.failure) return;
    const queue: HomeHostReads = new HomeHostReads((hostId, signal) => business.readHostOverview({ hostId, registrationId, signal }),
      (rows, busy) => setHosts({ reader: queue, rows, busy }));
    return queue;
  }, [enabled, hasWorkbench, business, registrationId, epoch, directory.failure, permissions]);
  const active = live?.active;
  const requests = available.filter(row => !row.offline || row.hostId === active?.hostId).map(row => ({
    hostId: row.hostId,
    revision: JSON.stringify([row.revision, unread[hostTargetKey(row.hostId)]?.lastEventAt, row.hostId === active?.hostId ? active : null]),
  }));
  requests.sort((a, b) => Number(b.hostId === active?.hostId) - Number(a.hostId === active?.hostId));
  const revisions = JSON.stringify(requests);
  const lastRequest = useRef(generation);
  useEffect(() => {
    setHosts(undefined);
    if (!reader || !business) return;
    const unsubscribe = business.subscribeSessionRetirement((hostId, sessionId) => {
      const target = detailRead.current;
      if (target?.hostId === hostId && target.sessionId === sessionId) {
        target.controller.abort();
        setDetail(undefined);
      }
      reader.retireSession(hostId, sessionId);
    });
    return () => { unsubscribe(); reader.stop(); };
  }, [reader, business]);
  useEffect(() => {
    if (!reader) return;
    reader.sync(requests, lastRequest.current !== generation);
    lastRequest.current = generation;
    const expiry = setTimeout(() => { reader.stop(); setHosts(undefined); }, 90_000);
    return () => clearTimeout(expiry);
  }, [reader, revisions, generation]);

  const scope = enabled ? botStore?.homeTaskScope() ?? "" : "";
  const botEvents = Object.entries(unread).filter(([key]) => key.startsWith("bot:")).map(([key, entry]) => [key, entry.lastEventAt]);
  const botRevision = JSON.stringify(botEvents);
  useEffect(() => {
    if (!scope || !botStore) { setBots(undefined); return; }
    const controller = new AbortController();
    const publish = (sources: readonly HomeTaskSource[], busy: boolean) => {
      if (controller.signal.aborted || botStore.homeTaskScope() !== scope) return;
      setBots(previous => {
        if (!busy || !previous || previous.scope !== scope) return { scope, sources, busy };
        const prior = new Map(previous.sources.map(source => [source.key, source]));
        return { scope, busy, sources: sources.map(source => source.status === "loading" ? prior.get(source.key) ?? source : source) };
      });
    };
    void botStore.readHomeTasks(controller.signal, rows => publish(rows, true))
      .then(rows => publish(rows, false), () => publish(unavailableBots, false));
    const expiry = setTimeout(() => {
      publish(unavailableBots, false);
      controller.abort();
    }, 90_000);
    return () => { controller.abort(); clearTimeout(expiry); };
  }, [botStore, scope, botRevision, generation]);

  const onDetailChange = useCallback((item?: HomeTask) => {
    detailRead.current?.controller.abort();
    setDetail(undefined);
    if (!reader || !business || !registrationId || item?.bucket !== "running" || item.origin.kind !== "host") return;
    const controller = new AbortController();
    detailRead.current = { controller, hostId: item.origin.hostId, sessionId: item.origin.sessionId };
    void business.readHostTaskDetail({ ...item.origin, registrationId, signal: controller.signal }).then(value => {
      if (value && !controller.signal.aborted) setDetail({ key: item.key, updatedAt: item.updatedAt, value });
    }).catch(() => {}); // The original session remains accessible without a Timeline.
  }, [reader, business, registrationId, revisions]);
  useEffect(() => () => detailRead.current?.controller.abort(), [onDetailChange]);

  const current = useMemo(() => live && client && activeHostOverview(live, client.sampleTrustedTime().now),
    [client, active, live?.policyRevision, live?.pending, live?.pendingSettlements, live?.sessions, live?.recentTurns,
      live?.timeline, live?.caps, live?.archivedFilter, live?.accessLost]);
  const overview = hosts && hosts.reader === reader ? hosts.rows : empty;
  const botSources = scope && bots && bots.scope === scope ? bots.sources : emptySources;
  const botBusy = Boolean(scope && (!bots || bots.scope !== scope || bots.busy));
  const busy = botBusy || Boolean(hosts && hosts.reader === reader && hosts.busy);
  const directoryStatus = botStore?.getSnapshot().directoryStatus;
  const snapshot = useMemo(() => {
    if (!client) return { sources: [], items: [] };
    const now = client.sampleTrustedTime().now;
    const sources = available.map(row => {
      const fetched = overview.get(row.hostId);
      let summary = row.hostId === active?.hostId && current && reader ? mergeActiveOverview(current, fetched, live?.sessions ?? []) : fetched;
      if (row.hostId === active?.hostId ? live?.accessLost : row.offline) summary = "unavailable";
      return hostTaskSource(row, summary, now);
    });
    sources.push(...botSources);
    if (botStore && !botSources.length && (!scope || botBusy) && directoryStatus !== "unsupported") {
      sources.push({ key: "bot:directory", label: "Bots", status: botBusy ? "loading" : "unavailable", items: [] });
    }
    if (hasWorkbench && !directory.rows) sources.push({ key: "host:directory", label: "电脑", status: "unavailable", items: [] });
    const value = homeTaskSnapshot(sources, now, order.current);
    if (!detail || !reader || detailRead.current?.controller.signal.aborted) return value;
    return { ...value, items: value.items.map(item => item.key === detail.key && item.origin.kind === "host"
      && item.origin.hostId === detail.value.hostId && item.origin.sessionId === detail.value.sessionId
      && item.updatedAt === detail.updatedAt && item.bucket === "running"
      ? { ...item, ...taskProgress(detail.value) } : item) };
  }, [active, available, live?.accessLost, live?.archivedFilter, current, overview, botSources, scope, botBusy, botStore, directoryStatus, reader, detail, clock, client, hasWorkbench, directory.rows]);
  useEffect(() => {
    order.current = new Map(snapshot.items.map((item, index) => [item.key, index]));
    const next = snapshot.items.reduce((min, row) => Math.min(min, row.expiresAt ?? Infinity), Infinity);
    if (!Number.isFinite(next) || !client) return;
    const timer = setTimeout(() => tick(value => value + 1), Math.min(2_147_483_647, Math.max(1, next - client.sampleTrustedTime().now)));
    return () => clearTimeout(timer);
  }, [snapshot, client]);
  return { snapshot, overview, busy, requestRefresh, onDetailChange, available };
}
