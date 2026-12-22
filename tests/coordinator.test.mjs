import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { recoverDelivery } from '../lib/recovery.mjs';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Coordinator } from '../lib/coordinator.mjs';
import { policy as basePolicy, request as original, TX, OTHER_HASH, mockRpc } from './receipt-fixture.mjs';

const start = Date.parse('2026-09-01T00:00:00.000Z');
const day = 86_400_000;
const unit = '9007199254740993'; // One unit above exact binary64 integer precision.
const policy = {
  id: 'report-v2',
  allowedChain: 'eip155:84532',
  allowedAsset: 'demo:usdc',
  allowedPayer: 'buyer',
  allowedRecipient: 'merchant',
  allowedResource: 'report',
  minimumConfirmations: 3,
  perPaymentLimit: unit,
  budgetLimit: String(2n * BigInt(unit)),
  rollingWindowMs: day,
  expiresAt: new Date(start + 3 * day).toISOString(),
};

function request(n, amount = unit) {
  return {
    requestId: 'req-' + n,
    intentId: 'intent-' + n,
    purpose: 'Synthetic risk report',
    chain: policy.allowedChain,
    asset: policy.allowedAsset,
    payer: 'buyer',
    recipient: 'merchant',
    resourceId: 'report',
    amount,
  };
}

function settled(req, id, transactionId = TX) {
  return {
    id,
    type: 'payment.confirmed',
    requestId: req.requestId,
    at: new Date(start + 60_000).toISOString(),
    evidence: {
      synthetic: true,
      kind: 'synthetic-payment-receipt',
      success: true,
      requestId: req.requestId,
      intentId: req.intentId,
      asset: req.asset,
      chain: req.chain,
      sender: req.payer,
      recipient: req.recipient,
      amount: req.amount,
      transactionId,
      confirmations: 3,
    },
  };
}

function ledger(t) {
  const dir = mkdtempSync(join(tmpdir(), 'paylatch-test-'));
  const path = join(dir, 'book.sqlite');
  const state = { now: start, path };
  const connections = [];
  t.after(() => {
    for (const c of connections) c.close();
    rmSync(dir, { recursive: true, force: true });
  });
  state.open = (options = {}) => {
    const c = new Coordinator({ path, policy, mode: 'synthetic', clock: () => state.now, ...options });
    connections.push(c);
    return c;
  };
  return state;
}

async function race(t, { path, now }, requests, action) {
  const jobs = requests.map((request) => {
    const child = fork(new URL('./coordinator-worker.mjs', import.meta.url), [], { execArgv: [] });
    t.after(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill();
    });
    const exit = once(child, 'exit');
    const ready = once(child, 'message');
    child.send({ path, policy, now, request, action });
    return { child, ready, exit };
  });
  await Promise.all(
    jobs.map(async ({ ready, exit }) => {
      const [state] = await Promise.race([ready, exit]);
      assert.equal(state, 'ready', 'Worker failed to open ledger');
    }),
  );
  return Promise.all(
    jobs.map(async ({ child, exit }) => {
      const reply = once(child, 'message');
      child.send('go');
      if (action === 'crash') return (await exit)[1];
      const [result] = await Promise.race([reply, exit]);
      assert.equal((await exit)[0], 0);
      return result.code;
    }),
  );
}

test(
  'five processes compete for two reservations and race one dispatch claim',
  { timeout: 20_000 },
  async (t) => {
    const file = ledger(t);
    const codes = await race(
      t,
      file,
      [1, 2, 3, 4, 5].map((i) => request(i)),
      'reserve',
    );
    assert.deepEqual(codes.sort(), [
      'AUTHORIZED_AND_RESERVED',
      'AUTHORIZED_AND_RESERVED',
      'BUDGET_EXCEEDED',
      'BUDGET_EXCEEDED',
      'BUDGET_EXCEEDED',
    ]);
    const db = file.open();
    const { budget, purchases } = db.exportEvidence();
    assert.equal(budget.reserved, '18014398509481986');
    assert.equal(budget.remaining, '0');
    const { request: req } = purchases.find((p) => p.paymentStatus === 'reserved');
    const claims = await race(t, file, [req, req, req], 'claim');
    assert.deepEqual(claims.sort(), ['CLAIMED', 'CLAIM_ALREADY_USED', 'CLAIM_ALREADY_USED']);
    assert.equal(db.exportEvidence().events.filter((e) => e.code === 'CLAIMED').length, 1);
  },
);

test(
  'a process killed after commit cannot reissue or replace the purchase on restart',
  { timeout: 20_000 },
  async (t) => {
    const file = ledger(t),
      req = request(1);
    const initial = new Coordinator({ path: file.path, policy, mode: 'synthetic', clock: () => file.now });
    assert.ok(initial.reserve(req).ok);
    initial.close();
    assert.deepEqual(await race(t, file, [req], 'crash'), ['SIGKILL']);
    file.now += 2 * day;
    const db = file.open();
    assert.equal(db.get(req.requestId).paymentStatus, 'uncertain');
    assert.equal(db.claim(req.requestId).code, 'CLAIM_ALREADY_USED');
    assert.equal(db.reserve(req).code, 'ORIGINAL_REQUEST_REPLAY');
    assert.equal(db.reserve({ ...req, requestId: 'replacement' }).code, 'INTENT_ALREADY_EXISTS');
    assert.equal(db.reserve({ ...req, intentId: 'unrelated' }).code, 'REQUEST_ID_CONFLICT');
    assert.equal(db.exportEvidence().budget.reserved, unit);
    assert.equal(db.notify(settled(req, 'late')).code, 'PAYMENT_CONFIRMED');
    assert.equal(db.get(req.requestId).deliveryStatus, 'not-received');
    assert.equal(db.exportEvidence().events.filter((e) => e.code === 'CLAIMED').length, 1);
  },
);

test('policy and mode cannot be changed by opening another connection, even after policy expiry', (t) => {
  const file = ledger(t),
    db = file.open();
  const a = request('a'),
    b = request('b');
  db.reserve(a);
  db.reserve(b);
  db.claim(b.requestId);
  file.now += 3 * day;
  assert.equal(db.claim(a.requestId).code, 'POLICY_EXPIRED');
  assert.equal(db.reserve(request('c')).code, 'POLICY_EXPIRED');
  assert.equal(db.notify(settled(b, 'after-expiry')).ok, true);
  assert.equal(db.exportEvidence().expired, true);
  assert.equal(db.exportEvidence().budget.reserved, unit);
  assert.throws(() => file.open({ mode: 'provider' }), /differs/);
  assert.throws(() => file.open({ policy: { ...policy, budgetLimit: '99999999999999999' } }), /differs/);
  file.now = start;
  assert.throws(() => db.claim(a.requestId), /regressed ledger clock/);
  file.now += 3 * day;
  assert.equal(db.get(a.requestId).claimedAt, null);
  assert.equal(db.claim(a.requestId).code, 'POLICY_EXPIRED');
});

test('late evidence starts the rolling window at first observation, while unclaimed reserves never age out', (t) => {
  const file = ledger(t),
    db = file.open(),
    a = request(1),
    b = request(2);
  db.reserve(a);
  db.reserve(b);
  db.claim(a.requestId);
  file.now += day;
  assert.equal(db.notify(settled(a, 'old')).code, 'PAYMENT_CONFIRMED');
  file.now += day - 1;
  assert.equal(db.notify(settled(a, 'again')).code, 'SETTLEMENT_ALREADY_RECORDED');
  assert.equal(db.reserve(request(3, '1')).code, 'BUDGET_EXCEEDED');
  file.now++;
  assert.equal(db.exportEvidence().budget.spent, '0');
  assert.equal(db.exportEvidence().budget.reserved, unit);
  assert.equal(db.reserve(request(3, '1')).code, 'BUDGET_EXCEEDED'); // refused intent stays refused
  assert.equal(db.reserve(request(4)).ok, true);
});

test('deduplication covers rejected observations, transaction hash casing and cross-purchase reuse', (t) => {
  const file = ledger(t),
    db = file.open(),
    a = request(1),
    b = request(2);
  db.reserve(a);
  db.reserve(b);
  db.claim(a.requestId);
  db.claim(b.requestId);
  const wrong = settled(a, 'disputed');
  wrong.evidence.recipient = 'wrong-destination';
  assert.equal(db.notify(wrong).code, 'EVIDENCE_MISMATCH');
  const reopened = file.open();
  assert.deepEqual(reopened.notify(wrong), { ok: false, code: 'DUPLICATE_EVENT' });
  assert.equal(reopened.notify(settled(a, 'disputed')).code, 'EVENT_ID_CONFLICT');
  const valid = settled(a, 'new-observation');
  assert.equal(reopened.notify(valid).ok, true);
  assert.equal(db.notify(valid).code, 'DUPLICATE_EVENT');
  assert.equal(db.notify(settled(b, 'another-request', TX.toUpperCase())).code, 'TRANSACTION_REUSED');
  assert.equal(db.notify(settled(a, 'different-payment', 'different-tx')).code, 'CONFLICTING_SETTLEMENT');
  const trace = JSON.parse(JSON.stringify(db.exportEvidence()));
  assert.equal(trace.events.find((e) => e.id === 'disputed').data.evidence.recipient, 'wrong-destination');
  assert.equal(trace.purchases[0].transactionId, TX);
  assert.equal(trace.purchases[1].transactionId, null);
  assert.equal(trace.budget.reserved, unit);
  assert.equal(trace.budget.spent, unit);
});

test('timeout and valid receipt commute across separate connections with different source timestamps', (t) => {
  const req = request(1),
    receipt = settled(req, 'payment');
  const timeout = {
    type: 'payment.timed_out',
    id: 'timeout',
    requestId: req.requestId,
    at: new Date(start).toISOString(),
  };
  function scenario(first, second) {
    const file = ledger(t),
      one = file.open(),
      two = file.open();
    one.reserve(req);
    one.claim(req.requestId);
    file.now += 2 * day;
    assert.ok(two.notify(first).ok);
    assert.ok(one.notify(second).ok);
    return { purchase: one.get(req.requestId), budget: two.exportEvidence().budget };
  }
  const result = scenario(timeout, receipt);
  assert.equal(result.purchase.paymentStatus, 'confirmed');
  assert.deepEqual(scenario(receipt, timeout), result);
});

test('a registered provider request cannot be claimed or settled with synthetic inputs, outages preserve exposure', async (t) => {
  const db = ledger(t).open({ mode: 'provider', policy: basePolicy });
  assert.ok(db.registerOriginal(original).ok);
  assert.equal(db.reserve(original).code, 'OBSERVATION_ONLY');
  assert.equal(db.claim(original.requestId).code, 'OBSERVATION_ONLY');
  assert.equal(db.notify(settled(original, 'synthetic')).code, 'OBSERVATION_ONLY');
  assert.equal(db.recordDelivery(original.requestId, { code: 'RECOVERED' }).ok, false);
  assert.equal((await db.observe(original.requestId)).code, 'WALLET_MCP_UNAVAILABLE');
  const trace = db.exportEvidence();
  assert.equal(trace.purchases[0].authorizationStatus, 'external-unverified');
  assert.equal(trace.purchases[0].transactionId, null);
  assert.equal(trace.budget.reserved, original.amount);
  assert.equal(trace.events.at(-1).data.status, 'pending');
});

test('schema rejection precedes persistence and cannot be bypassed using extra callback fields', (t) => {
  const db = ledger(t).open(),
    req = request(1);
  assert.equal(db.reserve({ ...req, amount: 3 }).ok, false);
  assert.equal(db.reserve({ ...req, recipient: 'another' }).code, 'POLICY_REFUSED');
  assert.equal(db.reserve(req).code, 'REQUEST_ID_CONFLICT');
  assert.equal(db.claim(req.requestId).code, 'NOT_AUTHORIZED');
  assert.equal(
    db.reserve({ ...request(2), resourceId: 'https://example.org/path?query=hidden' }).ok,
    false,
  );
  const e = settled(req, 'with-extra');
  e.evidence.extra = 'discard-me';
  assert.equal(db.notify(e).code, 'INVALID_SCHEMA');
  assert.equal(db.exportEvidence().budget.reserved, '0');
  assert.doesNotMatch(JSON.stringify(db.exportEvidence()), /discard-me|hidden/);
});

test('an unsupported provider binding has an explicit refusal and never reaches the wallet', async (t) => {
  const file = ledger(t);
  let calls = 0;
  const db = file.open({
    mode: 'provider',
    client: {
      async callTool() {
        calls++;
      },
    },
  });
  const req = request(1); // synthetic token and parties
  assert.ok(db.registerOriginal(req).ok);
  assert.equal((await db.observe(req.requestId)).code, 'BINDING_UNSUPPORTED');
  assert.equal(calls, 0);
  assert.equal(db.exportEvidence().events.at(-1).data.code, 'BINDING_UNSUPPORTED');
  assert.equal(db.get(req.requestId).paymentStatus, 'uncertain');
});

test('a pending provider hash remains pinned across restart and cannot be replaced or reused', async (t) => {
  const file = ledger(t),
    rpc = await mockRpc(t);
  let status = 'pending',
    txHash = OTHER_HASH;
  const client = {
    async callTool() {
      return { structuredContent: { status, txHash } };
    },
  };
  const options = { mode: 'provider', policy: basePolicy, client, rpcUrl: rpc.url };
  const db = file.open(options);
  const { requestId } = original;
  assert.ok(db.registerOriginal(original).ok);
  assert.equal((await db.observe(requestId)).code, 'PROVIDER_PENDING');
  assert.equal(db.get(requestId).transferRef, OTHER_HASH);
  assert.equal(db.get(requestId).transactionId, null);
  const next = file.open(options);
  assert.ok(next.registerOriginal({ ...original, requestId: 'another', intentId: 'other' }).ok);
  assert.equal((await next.observe('another')).code, 'TRANSACTION_REUSED');
  txHash = TX;
  status = 'completed';
  assert.equal((await next.observe(requestId)).code, 'CONFLICTING_SETTLEMENT');
  assert.equal(next.get(requestId).transferRef, OTHER_HASH);
  assert.equal(next.get(requestId).paymentStatus, 'uncertain');
  assert.equal(next.exportEvidence().budget.spent, '0');
});

test('expiry while waiting for a delivery commit keeps the ledger paid and undelivered', async (t) => {
  const file = ledger(t),
    db = file.open(),
    req = request(1);
  const { requestId, intentId, resourceId } = req;
  const jobId = 'report';
  let record;
  const server = createServer((request, response) => {
    const binding = { requestId, intentId, resourceId, transactionId: TX, jobId };
    const payload = request.url.endsWith('/status')
      ? { status: 'ready', resultUrl: record.resultUrl }
      : { content: 'Demo', deliveryId: 'item' };
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ ...binding, ...payload }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const merchantOrigin = 'http://127.0.0.1:' + server.address().port;
  const base = merchantOrigin + '/jobs/' + jobId;
  record = {
    kind: 'merchant-job-v1',
    jobId,
    statusUrl: base + '/status',
    resultUrl: base + '/result',
    expiresAt: new Date(start + 120_000).toISOString(),
  };
  assert.ok(db.reserve(req, record).ok);
  assert.ok(db.claim(requestId).ok);
  assert.ok(db.notify(settled(req, 'payment')).ok);
  // The fetch finished just before expiry. The database lock became available at expiry.
  file.now = Date.parse(record.expiresAt);
  const result = await recoverDelivery(db, requestId, { clock: () => file.now - 1, merchantOrigin });
  assert.equal(result.code, 'RECOVERY_EXPIRED');
  assert.equal(result.content, undefined);
  assert.equal(db.get(requestId).deliveryStatus, 'not-received');
  assert.equal(db.exportEvidence().budget.spent, unit);
});
