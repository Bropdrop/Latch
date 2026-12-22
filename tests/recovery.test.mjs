import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { DEMO_POLICY, STARTED_AT, newScenario, advanceScenario } from '../dist/scenarios.mjs';
import { Coordinator } from '../lib/coordinator.mjs';
import { validateRecovery, recoverDelivery } from '../lib/recovery.mjs';
import { runRecovery } from '../scripts/recover-purchase.mjs';

test('after restart, retrieve the original result without another claim or storing the body', async () => {
  const trace = await runRecovery();
  assert.equal(JSON.stringify(trace).includes('light rain'), false);
});

async function fixture(t) {
  const initial = newScenario('missing-content');
  const request = initial.requests[0].binding;
  const receipt = advanceScenario(initial).state.journal.at(-1).event;
  const { requestId, intentId, resourceId } = request;
  let now = Date.parse(STARTED_AT);
  const clock = () => now;
  const db = new Coordinator({ mode: 'synthetic', policy: DEMO_POLICY, path: ':memory:', clock });
  const jobId = 'demo-job';
  const data = { requestId, intentId, resourceId, transactionId: receipt.evidence.transactionId, jobId };
  let reply;
  const calls = [];
  const server = createServer((req, res) => {
    calls.push(req.url);
    res.setHeader('Content-Type', 'application/json');
    reply(req, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    db.close();
    server.close();
  });
  const merchantOrigin = 'http://127.0.0.1:' + server.address().port;
  const base = merchantOrigin + '/jobs/' + jobId;
  const job = {
    jobId,
    kind: 'merchant-job-v1',
    statusUrl: base + '/status',
    resultUrl: base + '/result',
    expiresAt: '2026-12-22T14:05:00.000Z',
  };
  return {
    calls,
    data,
    db,
    job,
    requestId,
    start(record = job) {
      assert.equal(db.reserve(request, record).ok, true);
      assert.equal(db.claim(requestId).ok, true);
    },
    confirm() {
      now += 60_000;
      assert.equal(db.notify(receipt).ok, true);
    },
    expire() {
      now = Date.parse(job.expiresAt);
    },
    async get(fn, origin = merchantOrigin) {
      reply = fn;
      return (await recoverDelivery(db, requestId, { clock, merchantOrigin: origin })).code;
    },
  };
}

test('no network for unsupported sellers, uncertain transfers, foreign origins or expired jobs', async (t) => {
  const f = await fixture(t);
  f.start(null);
  f.confirm();
  assert.equal(await f.get(), 'RECOVERY_UNSUPPORTED');
  const g = await fixture(t);
  g.start();
  assert.equal(await g.get(), 'PAYMENT_UNCONFIRMED');
  g.confirm();
  assert.equal(await g.get(undefined, 'https://merchant.invalid'), 'RECOVERY_REFUSED');
  g.expire();
  assert.equal(await g.get(), 'RECOVERY_EXPIRED');
  assert.deepEqual(g.calls, []);
  assert.equal(g.db.get(g.requestId).paymentStatus, 'confirmed');
  assert.equal(g.db.get(g.requestId).deliveryStatus, 'not-received');
});

test('refuse unsafe links, payment challenges, redirects and foreign results without fallback', async (t) => {
  const f = await fixture(t);
  for (const suffix of ['?token=other', '#fragment', '/../result'])
    assert.throws(() => validateRecovery({ ...f.job, resultUrl: f.job.resultUrl + suffix }));
  f.start();
  f.confirm();
  const status = { ...f.data, status: 'ready', resultUrl: f.job.resultUrl };
  for (const [http, code] of [
    [302, 'RECOVERY_REFUSED'],
    [402, 'RECOVERY_REFUSED'],
    [410, 'RECOVERY_EXPIRED'],
    [202, 'RECOVERY_PENDING'],
    [500, 'RESULT_UNAVAILABLE'],
  ]) {
    assert.equal(await f.get((_, res) => res.writeHead(http, { Location: f.job.resultUrl }).end()), code);
  }
  assert.equal(
    await f.get((_, res) => res.end(JSON.stringify({ ...status, resultUrl: 'https://other.invalid/' }))),
    'RECOVERY_MISMATCH',
  );
  assert.equal(f.calls.length, 6);
  const deliver = (change) => (req, res) =>
    res.end(
      JSON.stringify(
        req.url.endsWith('status')
          ? status
          : { ...f.data, content: 'Result', deliveryId: 'abc', ...change },
      ),
    );
  for (const key of Object.keys(f.data))
    assert.equal(await f.get(deliver({ [key]: 'other' })), 'RECOVERY_MISMATCH');
  assert.equal(await f.get(deliver({ content: 'x'.repeat(65536) })), 'RESULT_UNAVAILABLE');
  assert.equal(f.db.get(f.requestId).deliveryStatus, 'not-received');
  assert.equal(await f.get(deliver({})), 'RECOVERED');
  const before = f.db.get(f.requestId).delivery;
  assert.equal(await f.get(deliver({ content: 'Different' })), 'CONFLICTING_DELIVERY');
  assert.deepEqual(f.db.get(f.requestId).delivery, before);
});
