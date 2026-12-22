#!/usr/bin/env node
// Local, synthetic replay of a seller's opt-in job contract. No wallet.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DEMO_POLICY, newScenario, advanceScenario, STARTED_AT } from '../dist/scenarios.mjs';
import { Coordinator } from '../lib/coordinator.mjs';
import { recoverDelivery } from '../lib/recovery.mjs';

// Use the very same request and receipt as the browser's missing-content case.
export async function runRecovery() {
  const initial = newScenario('missing-content');
  const request = initial.requests[0].binding;
  const receipt = advanceScenario(initial).state.journal.at(-1).event;
  const { requestId, intentId, resourceId } = request;
  const jobId = 'weather-17';
  const expected = {
    requestId,
    intentId,
    resourceId,
    transactionId: receipt.evidence.transactionId,
    jobId,
  };
  const directory = mkdtempSync(join(tmpdir(), 'paylatch-'));
  const methods = [];
  const merchant = createServer((req, res) => {
    methods.push(`${req.method} ${req.url}`);
    res.setHeader('Content-Type', 'application/json');
    if (req.method !== 'GET') return res.writeHead(405).end();
    if (req.url === '/jobs/weather-17/status')
      return res.end(JSON.stringify({ ...expected, status: 'ready', resultUrl: recovery.resultUrl }));
    if (req.url === '/jobs/weather-17/result')
      return res.end(
        JSON.stringify({
          ...expected,
          deliveryId: 'report-17',
          content: 'Synthetic forecast, light rain.',
        }),
      );
    res.writeHead(404).end();
  });
  let db;
  let recovery;
  try {
    merchant.listen(0, '127.0.0.1');
    await once(merchant, 'listening');
    const merchantOrigin = 'http://127.0.0.1:' + merchant.address().port;
    const base = merchantOrigin + '/jobs/' + jobId;
    recovery = {
      kind: 'merchant-job-v1',
      jobId,
      statusUrl: base + '/status',
      resultUrl: base + '/result',
      expiresAt: '2026-12-22T14:30:00.000Z',
    };
    let now = Date.parse(STARTED_AT);
    const clock = () => now;
    const open = () =>
      new Coordinator({
        mode: 'synthetic',
        policy: DEMO_POLICY,
        path: join(directory, 'demo.sqlite'),
        clock,
      });
    db = open();
    assert.equal(db.reserve(request, recovery).ok, true);
    assert.equal(db.claim(requestId).ok, true);
    db.close();
    now += 60_000;
    db = open();
    assert.equal(db.claim(requestId).code, 'CLAIM_ALREADY_USED');
    assert.equal(db.reserve({ ...request, requestId: 'replacement' }).code, 'INTENT_ALREADY_EXISTS');
    assert.equal(db.notify(receipt).ok, true);
    const before = db.get(requestId);
    assert.equal(before.paymentStatus, 'confirmed');
    assert.equal(before.deliveryStatus, 'not-received');
    const budget = db.exportEvidence().budget;
    now += 60_000;
    const result = await recoverDelivery(db, requestId, { merchantOrigin, clock });
    assert.equal(result.code, 'RECOVERED');
    assert.equal(result.content, 'Synthetic forecast, light rain.');
    assert.deepEqual(methods, ['GET /jobs/weather-17/status', 'GET /jobs/weather-17/result']);
    const evidence = db.exportEvidence();
    assert.deepEqual(evidence.budget, budget);
    assert.equal(db.get(requestId).deliveryStatus, 'received');
    return {
      notice:
        'Synthetic local seller and payment. The loopback URLs are historical and expire when this process exits.',
      before,
      methods,
      evidence,
    };
  } finally {
    db?.close();
    merchant.close();
    rmSync(directory, { recursive: true, force: true });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(await runRecovery(), null, 2));
}
