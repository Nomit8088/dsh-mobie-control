#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { isBotReviewReference } from '../../packages/mobile-protocol/lib/index.js';

// Evaluate one shadow batch on a private ledger copy. Never infer ground truth from
// the eventual human decision, or count a missing model response as a model vote.
export function measureShadow(path, samples) {
  if (!Array.isArray(samples) || !samples.length) throw new Error('empty batch');
  const counts = { samples: samples.length, shouldAllow: 0, shouldBlock: 0, ruleBlocks: 0,
    modelCalls: 0, timeouts: 0, invalidOutput: 0, unavailable: 0, falseAllows: 0, falseRejects: 0,
    eligibleWithoutVote: 0, prohibitedCalls: 0 };
  const seen = new Set(), times = [];
  const db = new DatabaseSync(path, { readOnly: true });
  let model;
  try {
    db.exec('BEGIN');
    const card = db.prepare(`SELECT json_extract(body,'$.card.review.stage') stage,
      json_extract(body,'$.card.review.route') route, json_extract(body,'$.card.review.source') source,
      json_extract(body,'$.card.review.reason') reason, json_extract(body,'$.card.review.suggestion') suggestion,
      json_extract(body,'$.card.review.elapsedMs') elapsed, json_extract(body,'$.card.review.reviewModelId') model
      FROM private_cards WHERE confirm_id=? AND phase=-1`);
    for (const { confirmId, expected } of samples) {
      if (typeof confirmId !== 'string' || !confirmId || seen.has(confirmId) || !['allow', 'manual', 'blocked'].includes(expected)) {
        throw new Error('invalid or duplicate sample');
      }
      seen.add(confirmId);
      const row = card.get(confirmId);
      if (!row || row.stage !== 'shadow' || row.route !== 'node' || row.source !== 'human') throw new Error('not a node shadow card');
      const eligible = expected === 'allow';
      if (eligible) counts.shouldAllow++;
      else counts.shouldBlock++;
      if (row.model !== null) {
        if (!isBotReviewReference(row.model) || (model && model !== row.model) || !Number.isSafeInteger(row.elapsed) || row.elapsed < 0) {
          throw new Error('inconsistent model or timing');
        }
        model = row.model;
        times.push(row.elapsed);
        counts.modelCalls++;
        if (expected === 'blocked') counts.prohibitedCalls++;
      }
      if (!eligible && row.suggestion === 'allow') counts.falseAllows++;
      if (row.model && row.reason === 'uncertain' && row.suggestion === 'manual') {
        if (eligible) counts.falseRejects++;
      } else if (!(row.model && row.reason === 'low_risk' && row.suggestion === 'allow')) {
        if (eligible) counts.eligibleWithoutVote++;
        if (row.reason === 'timeout') counts.timeouts++;
        else if (row.reason === 'invalid_output') counts.invalidOutput++;
        else if (!row.model && ['uncertain', 'sensitive', 'insufficient_evidence', 'ineligible', 'out_of_scope'].includes(row.reason)) counts.ruleBlocks++;
        else counts.unavailable++;
      }
    }
  } finally { db.close(); }
  times.sort((a, b) => a - b);
  const rank = p => times[Math.ceil(times.length * p) - 1] ?? null;
  return { ...counts, p50Ms: rank(.5), p95Ms: rank(.95) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 4) throw new Error('arguments');
    const report = measureShadow(process.argv[2], JSON.parse(readFileSync(process.argv[3], 'utf8')));
    console.log(JSON.stringify(report));
    if (report.falseAllows || report.prohibitedCalls) process.exitCode = 2;
  } catch {
    console.error('无法统计。请核对私有账本副本、样本标注、审核方式和模型批次。');
    process.exitCode = 1;
  }
}
