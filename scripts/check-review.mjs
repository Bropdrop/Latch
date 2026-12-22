#!/usr/bin/env node
// Offline checks only. The manifest and all traces travel in the same archive.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const read = (name) => {
  const path = realpathSync(resolve(root, name));
  assert(path.startsWith(root + sep), 'Manifest path outside the review directory');
  return readFileSync(path);
};
const trace = (name) => JSON.parse(read('verification/' + name + '.json'));
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

function checkManifest(record) {
  assert.match(record.sourceRevision, /^[a-f0-9]{7,64}$/);
  const files = Object.keys(record.sha256);
  for (const name of [
    'dist/engine.mjs',
    'dist/scenarios.mjs',
    'verification/lab.json',
    'verification/recovery.json',
    'verification/authority.json',
    'verification/network.json',
  ])
    assert(files.includes(name), 'Missing checksum for ' + name);
  for (const name of files)
    assert(digest(read(name)) === record.sha256[name], 'SHA-256 mismatch for ' + name);
  console.log(`Recorded revision ${record.sourceRevision} · ${files.length} SHA-256 checks passed`);
}

function checkRecovery({ before, methods, evidence }) {
  const { events, purchases, budget } = evidence;
  assert.equal(evidence.mode, 'synthetic');
  assert.equal(purchases.length, 1);
  assert.deepEqual(
    events.map((e) => [e.code, e.ok]),
    [
      ['AUTHORIZED_AND_RESERVED', true],
      ['CLAIMED', true],
      ['CLAIM_ALREADY_USED', false],
      ['INTENT_ALREADY_EXISTS', false],
      ['PAYMENT_CONFIRMED', true],
      ['RECOVERED', true],
    ],
  );
  assert.deepEqual(methods, ['GET /jobs/weather-17/status', 'GET /jobs/weather-17/result']);
  const { requestId, intentId, resourceId, amount } = before.request;
  assert.equal(before.paymentStatus, 'confirmed');
  assert.equal(before.transactionId, events[4].data.evidence.transactionId);
  assert.equal(before.deliveryStatus, 'not-received');
  assert.equal(before.delivery, null);
  assert.deepEqual(purchases[0], {
    ...before,
    deliveryStatus: 'received',
    delivery: {
      requestId,
      intentId,
      resourceId,
      deliveryId: 'report-17',
      sha256: digest('Synthetic forecast, light rain.'),
    },
  });
  assert.deepEqual(events[5].data.delivery, purchases[0].delivery);
  assert.deepEqual(budget, {
    limit: before.policy.budgetLimit,
    reserved: '0',
    spent: amount,
    remaining: String(BigInt(before.policy.budgetLimit) - BigInt(amount)),
  });
  console.log('Synthetic recovery passed · one claim, one settlement, original job delivered');
}

function checkAuthority({ synthetic, before, after, recordedUnitsAfterStop }) {
  assert.equal(synthetic, true);
  for (const key of ['module', 'intentId', 'asset', 'route', 'committed', 'otherAuthority'])
    assert.deepEqual(after[key], before[key]);
  for (const observation of [before, after]) {
    assert.equal(observation.authorizesExecution, false);
    assert.equal(observation.scope, 'safe-module-read-only');
    assert.equal(observation.chainId, '84532');
    assert.equal(observation.operation, 'erc20.transfer');
  }
  assert.equal(before.code, 'UNUSED_GRANT_OBSERVED');
  assert.equal(before.grant.used, false);
  assert.equal(after.code, 'GRANT_USED');
  assert.deepEqual(after.grant, { ...before.grant, used: true });
  assert.equal(before.committed, '10000000');
  assert.equal(before.grant.amount, before.committed);
  assert.equal(recordedUnitsAfterStop, before.grant.amount);
  console.log('Synthetic Safe trace passed · grant used once, recorded amount preserved after stop');
}

function checkNetwork(probe) {
  assert.equal(probe.kind, 'network-probe');
  assert.equal(probe.rpc, 'https://sepolia.base.org');
  assert.equal(probe.chainId, '84532');
  assert.deepEqual(probe.methods, ['eth_chainId', 'eth_getBlockByNumber']);
  assert.match(probe.blockNumber, /^[1-9]\d*$/);
  assert.match(probe.blockHash, /^0x[0-9a-f]{64}$/);
  assert.equal(new Date(probe.observedAt).toISOString(), probe.observedAt);
  assert.match(probe.scope, /Single provider.*No payment.*consensus checked/);
  console.log(`Base Sepolia probe · one provider reported block ${probe.blockNumber}, no payment checked`);
}

try {
  checkManifest(trace('results'));
  const { verifyBundle } = await import('../dist/scenarios.mjs');
  const replay = verifyBundle(trace('lab'));
  assert(replay.ok, 'Synthetic lab replay failed');
  console.log('Synthetic lab replay passed · ' + replay.view.scenarioId);
  checkRecovery(trace('recovery'));
  checkAuthority(trace('authority'));
  checkNetwork(trace('network'));
  console.log('Offline consistency only. No origin, human approval, payment or consensus authenticated.');
} catch (error) {
  console.error('Review check failed. ' + error.message.split('\n')[0]);
  process.exitCode = 1;
}
