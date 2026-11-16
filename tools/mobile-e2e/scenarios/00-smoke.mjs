#!/usr/bin/env node
/**
 * Stage-1 smoke: the harness itself can start / inspect / stop a real dsh web
 * instance with the P1 bridge plugin, and leaves no listening sockets behind.
 *
 * Covers: dsh launch -> bridge admin ready -> admin/info -> admin/pair/new (QR
 * payload contract) -> kill tree -> all three ports released -> deterministic
 * relaunch (persisted bridge TLS identity) -> kill again -> ports released.
 *
 * No LLM round-trip and no App client dependency: this is infrastructure proof.
 */
import { parsePairingUri } from '../../../packages/mobile-protocol/src/index.ts';

const PAIR_CODE_RE = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/;

async function portsClosed(host) {
  const { isPortOpen } = await import('../lib/dsh.mjs');
  const ports = host.ports;
  const open = {};
  for (const [name, port] of Object.entries(ports)) open[name] = await isPortOpen(port, name === 'bridge' ? host.config.tailnetHost : '127.0.0.1');
  return open;
}

export default {
  id: 'smoke',
  name: 'stage-1 process orchestration: dsh launch -> admin/info + pair/new -> kill tree -> ports released',
  stage: 1,
  needs: { hosts: 1 },
  async run(ctx) {
    const host = ctx.host(0);
    const adminInfo = await ctx.adminJson(0, '/info');
    ctx.assertStep(
      'smoke/admin-info-contract',
      adminInfo && adminInfo.host && adminInfo.host.hostId === host.adminInfo.host.hostId && typeof adminInfo.hostPubKey === 'string' && adminInfo.hostPubKey.length > 20,
      'admin/info is stable and carries hostId+hostPubKey (hostId=' + adminInfo.host.hostId + ')',
    );
    ctx.assertStep(
      'smoke/caps',
      Array.isArray(adminInfo.caps) && ['host/info', 'session/subscribe', 'session/send', 'pending/list', 'approval', 'question'].every((cap) => adminInfo.caps.includes(cap)),
      'bridge advertises the P1 capability set: ' + (adminInfo.caps || []).join(','),
    );
    const health = await ctx.adminJson(0, '/health');
    ctx.assertStep('smoke/admin-health', health && health.ok === true, 'admin/health ok');

    // --- /admin/pair/new: one-time pairing QR payload ----------------------
    const issued = await ctx.adminPairNew(0);
    ctx.assertStep(
      'smoke/pair-code',
      typeof issued.code === 'string' && PAIR_CODE_RE.test(issued.code) && typeof issued.expiresAt === 'number' && issued.expiresAt > Date.now(),
      'pair/new issued code=' + String(issued.code).slice(0, 2) + '**-**' + String(issued.code).slice(-2) + ' expiresAt in ' + Math.round((issued.expiresAt - Date.now()) / 1000) + 's',
    );
    const pairing = parsePairingUri(issued.pairingUri);
    ctx.assertStep(
      'smoke/pairing-uri',
      pairing.h === adminInfo.host.hostId && pairing.u === adminInfo.wsUrl && pairing.fp === adminInfo.tlsFp && pairing.hk === adminInfo.hostPubKey && pairing.c === issued.code && pairing.exp === issued.expiresAt,
      'pairing URI parses and binds hostId/wsUrl/tlsFp/hostPubKey/code/expiresAt to admin/info',
    );
    ctx.evidence('smoke: pairing URI payload (code + URI redacted)', {
      hostId: pairing.h,
      wsUrl: pairing.u,
      tlsFp: pairing.fp,
      hostName: pairing.hn,
      expiresAt: pairing.exp,
      parseOk: true,
    });

    // --- kill tree + port release -----------------------------------------
    const serverPid = host.dsh.pid;
    const killResult = await host.kill();
    ctx.assertStep('smoke/kill-tree', killResult.killed && killResult.killed.ok === true, 'taskkill /T /F killed dsh tree pid=' + serverPid);
    ctx.assertStep(
      'smoke/ports-released',
      killResult.ok === true,
      'dsh/bridge/admin ports released after kill: ' + JSON.stringify(killResult.portsClosed),
    );
    const stillOpen = await portsClosed(host);
    ctx.assertStep(
      'smoke/ports-stay-closed',
      Object.values(stillOpen).every((open) => open === false),
      'ports remain closed 500ms+ after kill-tree: ' + JSON.stringify(stillOpen),
    );
    await ctx.sleep(500);
    const later = await portsClosed(host);
    ctx.assertStep('smoke/no-respawn', Object.values(later).every((open) => open === false), 'no orphan listener respawned after kill-tree');

    // --- deterministic relaunch: persisted bridge TLS identity --------------
    ctx.progress('smoke: relaunching dsh on the same ports to prove deterministic lifecycle');
    await host.relaunch();
    const adminInfo2 = await ctx.adminJson(0, '/info');
    ctx.assertStep(
      'smoke/relaunch-tls-persisted',
      adminInfo2.tlsFp === adminInfo.tlsFp && adminInfo2.host.hostId === adminInfo.host.hostId,
      'relaunch on the same bridge dataDir keeps tlsFp+hostId (TLS identity persisted, R5 prerequisite)',
    );
    const kill2 = await host.kill();
    ctx.assertStep('smoke/second-kill-ports-released', kill2.ok === true, 'second kill releases all three ports: ' + JSON.stringify(kill2.portsClosed));

    return {
      hostId: adminInfo.host.hostId,
      wsUrl: adminInfo.wsUrl,
      caps: adminInfo.caps.length,
      pairCodeTtlMs: issued.expiresAt - Date.now(),
      firstKill: killResult.portsClosed,
      secondKill: kill2.portsClosed,
      relaunchTlsPersisted: adminInfo2.tlsFp === adminInfo.tlsFp,
    };
  },
};
