import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Linking } from "react-native";
import { isGitHubAppInstallationUrl, type AppConnection, type AppConnectionRequest } from "@dsh-mobile/protocol";
import type { PlatformAccountClient } from "../agent/platform-account.ts";
import { usePlatformAction } from "../ui/codex/usePlatformAction.ts";
import { connectionFailure, githubAuthorizationUrl, type ConnectionList, type ConnectResult } from "./app-connections-model.ts";

type Directory = { state: "loading" | "unavailable" } | { state: "error"; message: string } | { state: "ready"; data: ConnectionList };
interface ConnectionOwner {
  client: PlatformAccountClient;
  loginSessionId: string;
  registrationId: string | null;
  isCurrent: () => boolean;
}

export function useAppConnections({ client, loginSessionId, registrationId, isCurrent }: ConnectionOwner) {
  const [directory, setDirectory] = useState<Directory>({ state: registrationId ? "loading" : "unavailable" });
  const [attemptId, setAttemptId] = useState<string | null>(null);
  const [directoryVersion, setDirectoryVersion] = useState(0);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const current = useCallback(() => mounted.current && isCurrent(), [isCurrent]);
  const [foregroundPass, setForegroundPass] = useState(0);
  const handledForegroundPass = useRef(0);
  const { busy, notice, run } = usePlatformAction(client);

  const request = useCallback(async <Request extends AppConnectionRequest>(
    input: Request, signal: AbortSignal,
  ): Promise<ConnectResult<Request> | undefined> => {
    if (!registrationId || signal.aborted || !current()) return undefined;
    const result = await client.appConnectionRequest(registrationId, input, {
      expectedLoginSessionId: loginSessionId, registrationIsCurrent: current, signal,
    });
    return !signal.aborted && current() ? result : undefined;
  }, [client, current, loginSessionId, registrationId]);

  const readDirectory = useCallback(async (signal: AbortSignal) => {
    const result = await request({ action: "list" }, signal);
    if (!result) return;
    if (!result.ok) setDirectory({ state: "error", message: connectionFailure(result, "读取应用连接") });
    else if (!result.value) setDirectory({ state: "unavailable" });
    else {
      setDirectory({ state: "ready", data: result.value });
      setDirectoryVersion(version => version + 1);
    }
  }, [request]);

  const refresh = useCallback(() => {
    if (registrationId) run(readDirectory);
  }, [readDirectory, registrationId, run]);

  function openGitHubInstallations() {
    run(async signal => {
      const result = await request({ action: "installation", connectorId: "github" }, signal);
      if (!result) return;
      if (!result.ok) return connectionFailure(result, "读取 GitHub 安装入口");
      const url = result.value?.installationUrl;
      if (url != null && !isGitHubAppInstallationUrl(url)) return "平台返回的 GitHub 安装链接无效。";
      if (!current() || signal.aborted) return;
      try {
        await Linking.openURL(url ?? "https://github.com/settings/installations");
      } catch {
        if (current() && !signal.aborted) return "无法打开 GitHub 安装页面，请重试。";
      }
    });
  }

  function start() {
    if (attemptId || directory.state !== "ready" || !directory.data.enabledConnectors.includes("github")) return;
    run(async signal => {
      const result = await request({ action: "start", connectorId: "github" }, signal);
      if (!result) return;
      if (!result.ok) return connectionFailure(result, "发起 GitHub 授权");
      const value = result.value;
      const url = value && githubAuthorizationUrl(value.authorizationUrl);
      if (!url || !value) return "平台返回的 GitHub 授权链接无效。";
      if (!current() || signal.aborted) return;
      setAttemptId(value.attemptId);
      try {
        await Linking.openURL(url);
      } catch {
        if (!current() || signal.aborted) return;
        setAttemptId(null);
        return "无法打开浏览器，请重试。";
      }
    });
  }

  const checkStatus = useCallback(() => {
    if (!attemptId) { refresh(); return; }
    run(async signal => {
      const result = await request({ action: "status", attemptId }, signal);
      if (!result) return;
      if (!result.ok) {
        if (result.status === 404 || result.status === 410) setAttemptId(null);
        return connectionFailure(result, "查询授权结果");
      }
      if (!result.value) return "无法确认此次授权，请重试。";
      switch (result.value.state) {
        case "pending": return "GitHub 尚未完成授权。完成后可再次检查。";
        case "expired": setAttemptId(null); return "授权请求已过期，请重新连接。";
        case "failed": setAttemptId(null); return "GitHub 授权未完成，请重新连接。";
        case "connected":
          setAttemptId(null);
          await readDirectory(signal);
          return "GitHub 授权已完成。";
      }
    });
  }, [attemptId, readDirectory, refresh, request, run]);

  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => {
    let previous = AppState.currentState;
    const sub = AppState.addEventListener("change", next => {
      if (next === "active" && previous !== "active") setForegroundPass(pass => pass + 1);
      previous = next;
    });
    return () => sub.remove();
  }, []);
  useEffect(() => {
    if (!busy && foregroundPass !== handledForegroundPass.current) {
      handledForegroundPass.current = foregroundPass;
      checkStatus();
    }
  }, [busy, checkStatus, foregroundPass]);

  const replaceConnection = (connection: AppConnection) => setDirectory(prior => prior.state === "ready"
    ? { state: "ready", data: { ...prior.data, connections: prior.data.connections.map(item => item.connectionId === connection.connectionId ? connection : item) } }
    : prior);
  const removeConnection = (connectionId: string) => setDirectory(prior => prior.state === "ready"
    ? { state: "ready", data: { ...prior.data, connections: prior.data.connections.filter(item => item.connectionId !== connectionId) } }
    : prior);
  return { directory, directoryVersion, busy, notice, run, request, refresh, attemptId, start, checkStatus, openGitHubInstallations,
    abandonCheck: () => setAttemptId(null), replaceConnection, removeConnection };
}

export type AppConnectionsView = ReturnType<typeof useAppConnections>;