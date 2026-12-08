#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import {
  DSH_TAILNET_RELAY_READY, DSH_TAILNET_RELAY_SLOTS, openDirectDshSocket,
  openDshRelaySlot, parseDshRelayRequest, validateDshRelayClient,
} from "../../packages/bot-runtime/lib/dsh-transport.js";

const RETRY_MS = 500;

async function forward(from, to, signal) {
  while (!signal.aborted) {
    const text = await from.next(signal);
    signal.throwIfAborted();
    to.send(text);
  }
}

async function runSlot(options, signal, dependencies) {
  while (!signal.aborted) {
    let relay;
    let target;
    try {
      relay = await openDshRelaySlot(options, signal);
      const request = parseDshRelayRequest(await relay.next(relay.closed));
      target = await openDirectDshSocket(request, relay.closed, dependencies);
      relay.send(DSH_TAILNET_RELAY_READY);
      // These pumps treat every application message as opaque text. Closing either leg ends both.
      await Promise.race([forward(relay, target, relay.closed), forward(target, relay, relay.closed)]);
    } catch {
      // A failed dial or broken slot is signaled by closing that slot. The next slot starts fresh.
    } finally {
      relay?.close();
      target?.close();
    }
    if (!signal.aborted) await delay(RETRY_MS, undefined, { signal }).catch(() => {});
  }
}

/** Start the macOS host side of the reverse relay against a numeric loopback listener. */
export function startDshTailnetRelay(options, dependencies) {
  const settings = { host: options.host, port: options.port, authToken: options.authToken };
  validateDshRelayClient(settings);
  const controller = new AbortController();
  const slots = Array.from({ length: DSH_TAILNET_RELAY_SLOTS }, () => runSlot(settings, controller.signal, dependencies));
  return {
    async close() {
      controller.abort();
      await Promise.all(slots);
    },
  };
}

async function main() {
  const tokenFile = process.env.DSH_TAILNET_RELAY_AUTH_TOKEN_FILE;
  const port = process.env.DSH_TAILNET_RELAY_PORT;
  if (!tokenFile || !port || !/^\d+$/.test(port)) {
    throw new Error("Set DSH_TAILNET_RELAY_AUTH_TOKEN_FILE and DSH_TAILNET_RELAY_PORT");
  }
  const relay = startDshTailnetRelay({
    host: process.env.DSH_TAILNET_RELAY_HOST,
    port: Number(port),
    authToken: (await readFile(tokenFile, "utf8")).trim(),
  });
  const stop = () => { void relay.close(); };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main();
  } catch (error) {
    process.stderr.write(`[dsh-tailnet-relay] ${error.message}\n`);
    process.exitCode = 1;
  }
}
