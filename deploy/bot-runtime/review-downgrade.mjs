#!/usr/bin/env node
import { closeSync, lstatSync, openSync } from 'node:fs';
import { DatabaseSync, backup } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { isBotAutoReviewSettings } from '../../packages/mobile-protocol/lib/index.js';

function legacyPreference(raw) {
  if (typeof raw !== 'string') return null;
  try {
    const value = JSON.parse(raw);
    if (!isBotAutoReviewSettings(value) || value.route === 'node') return null;
    // Never turn a corrupt record or duplicate field into a valid smart preference.
    if (JSON.stringify(value) !== raw.replace(/[ \r\n\t]/g, '')) return null;
    const { route, ...legacy } = value;
    return route ? JSON.stringify(legacy) : raw;
  } catch { return null; }
}

/** Produce a separate CET-057 ledger while the node is stopped. Never edit signed JSON or overwrite a backup. */
export async function exportLegacyLedger(source, destination) {
  const original = new DatabaseSync(source, { readOnly: true });
  try {
    original.exec('BEGIN');
    if (original.prepare(`SELECT 1 FROM turn_intents WHERE status IN ('intent','dispatched') LIMIT 1`).get()
      || original.prepare(`SELECT 1 FROM confirmations WHERE status='pending' LIMIT 1`).get()
      || original.prepare(`SELECT 1 FROM private_cards WHERE phase>=0 OR json_extract(body,'$.card.decision')='pending'
        OR json_extract(body,'$.card.execution') IN ('running','waiting') LIMIT 1`).get()) {
      throw new Error('active work');
    }
    const state = original.prepare('SELECT signed_policy_json FROM node_trust_state WHERE id=1').get();
    const policy = JSON.parse(state?.signed_policy_json ?? 'null')?.payload;
    if (!policy || policy.localReview?.enabled !== false) throw new Error('missing shutdown policy');
    for (const suffix of ['-wal', '-shm', '-journal']) {
      if (lstatSync(destination + suffix, { throwIfNoEntry: false })) throw new Error('stale sidecar');
    }
    closeSync(openSync(destination, 'wx', 0o600));
    await backup(original, destination);
  } finally { original.close(); }

  const db = new DatabaseSync(destination);
  try {
    db.exec('BEGIN IMMEDIATE');
    // Keep revision and cursor high-water marks. The old node must acquire a fresh compatible signed envelope.
    db.exec(`UPDATE node_trust_state SET signed_policy_json=NULL, policy_expires_at=NULL WHERE id=1`);
    db.function('legacy_review', { deterministic: true }, legacyPreference);
    const preferences = db.prepare(`UPDATE bot_computer_settings SET auto_review_json=legacy_review(auto_review_json),
      revision=revision+1, updated_at=? WHERE auto_review_json IS NOT legacy_review(auto_review_json)`).run(Date.now());
    const cards = db.prepare(`UPDATE private_cards SET body=CASE json_extract(body,'$.card.review.route')
      WHEN 'node' THEN json_remove(body,'$.card.review') ELSE json_remove(body,'$.card.review.route') END
      WHERE json_type(body,'$.card.review.route') IS NOT NULL`).run();
    if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' || db.prepare('PRAGMA foreign_key_check').get()) {
      throw new Error('invalid export');
    }
    db.exec('COMMIT');
    return { preferences: preferences.changes, cards: cards.changes };
  } finally { db.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 4) throw new Error('invalid arguments');
    console.log(JSON.stringify(await exportLegacyLedger(process.argv[2], process.argv[3])));
  } catch {
    console.error('导出失败。请核对停写副本、关闭回执、在途请求和新目标路径。不可使用未成功导出的文件。');
    process.exitCode = 1;
  }
}
