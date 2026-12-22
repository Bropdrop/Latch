import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyEvent,
  budgetAt,
  canonical,
  clone,
  createSession,
  exportBundle as coreExport,
  getView as coreView,
  verifyBundle as coreVerify,
  MAX_EVENTS,
} from '../dist/engine.mjs';
import {
  SCENARIOS,
  DEMO_POLICY,
  STARTED_AT,
  newScenario,
  advanceScenario,
  attemptRetry,
  getView,
  exportBundle,
  verifyBundle,
} from '../dist/scenarios.mjs';

const at = (mins) => new Date(Date.parse(STARTED_AT) + mins * 60_000).toISOString();
function empty(policy = DEMO_POLICY) {
  return createSession({ policy, startedAt: STARTED_AT });
}
function request(n = 1, value = '10000000') {
  return {
    intentId: `intent-${n}`,
    requestId: `request-${n}`,
    chain: DEMO_POLICY.allowedChain,
    asset: DEMO_POLICY.allowedAsset,
    payer: DEMO_POLICY.allowedPayer,
    recipient: DEMO_POLICY.allowedRecipient,
    resourceId: DEMO_POLICY.allowedResource,
    amount: value,
    purpose: 'Synthetic API purchase',
  };
}
const purchase = (b = request(), id = 'buy', minute = 0) => ({
  id,
  type: 'purchase.requested',
  at: at(minute),
  policyId: DEMO_POLICY.id,
  request: b,
});
function receipt(b = request(), overrides = {}) {
  return {
    kind: 'synthetic-payment-receipt',
    synthetic: true,
    success: true,
    requestId: b.requestId,
    intentId: b.intentId,
    chain: b.chain,
    asset: b.asset,
    sender: b.payer,
    recipient: b.recipient,
    amount: b.amount,
    transactionId: `tx-${b.requestId}`,
    confirmations: 2,
    ...overrides,
  };
}
const confirm = (b = request(), overrides = {}, id = 'confirmed', minute = 1) => ({
  id,
  type: 'payment.confirmed',
  at: at(minute),
  requestId: b.requestId,
  evidence: receipt(b, overrides),
});
function run(s, e, code) {
  const r = applyEvent(s, e);
  if (code) assert.equal(r.result.code, code);
  return r.state;
}
function funded(b = request()) {
  return run(empty(), purchase(b), 'AUTHORIZED_AND_RESERVED');
}
const delivery = (b = request(), overrides = {}) => ({
  id: 'delivery',
  type: 'content.received',
  at: at(2),
  requestId: b.requestId,
  evidence: {
    kind: 'synthetic-delivery-receipt',
    synthetic: true,
    requestId: b.requestId,
    intentId: b.intentId,
    resourceId: b.resourceId,
    deliveryId: 'delivery-1',
    status: 'delivered',
    resultSummary: 'Synthetic response',
    ...overrides,
  },
});
const refundRequest = (id, value, minute = 3) => ({
  id: `refund-request-${id}`,
  type: 'refund.requested',
  at: at(minute),
  requestId: 'request-1',
  refundId: id,
  amount: value,
});
const refundConfirm = (id, value, minute = 4, overrides = {}) => ({
  id: `refund-confirm-${id}`,
  type: 'refund.confirmed',
  at: at(minute),
  requestId: 'request-1',
  refundId: id,
  evidence: {
    kind: 'synthetic-refund-receipt',
    synthetic: true,
    success: true,
    requestId: 'request-1',
    intentId: 'intent-1',
    chain: DEMO_POLICY.allowedChain,
    asset: DEMO_POLICY.allowedAsset,
    sender: DEMO_POLICY.allowedRecipient,
    recipient: DEMO_POLICY.allowedPayer,
    amount: value,
    transactionId: `refund-tx-${id}`,
    originalTransactionId: 'tx-request-1',
    confirmations: 2,
    ...overrides,
  },
});

for (const scenario of SCENARIOS)
  test(`fixture '${scenario.id}' preserves every intermediate state on export and replay`, () => {
    let state = newScenario(scenario.id);
    for (;;) {
      const bundle = JSON.parse(JSON.stringify(exportBundle(state)));
      const v = verifyBundle(bundle);
      assert.equal(v.ok, true, v.errors.join('; '));
      assert.deepEqual(v.view, getView(state));
      const secondPurchase = attemptRetry(state);
      assert.equal(secondPurchase.result.code, 'INTENT_ALREADY_EXISTS');
      assert.deepEqual(getView(secondPurchase.state).budget, getView(state).budget);
      assert.equal(verifyBundle(exportBundle(secondPurchase.state)).ok, true);
      if (!getView(state).canAdvance) break;
      state = advanceScenario(state).state;
    }
  });

test('timeout preserves the reserve; fresh purchase is blocked while original recovery does not spend', () => {
  let s = funded();
  s = run(
    s,
    { id: 'timeout', type: 'payment.timed_out', at: at(1), requestId: 'request-1' },
    'SETTLEMENT_UNCERTAIN',
  );
  const before = budgetAt(s);
  s = run(s, purchase({ ...request(), requestId: 'replacement' }, 'retry', 2), 'INTENT_ALREADY_EXISTS');
  assert.deepEqual(budgetAt(s), before);
  s = run(
    s,
    { id: 'recover', type: 'payment.recovery_requested', at: at(3), requestId: 'request-1' },
    'RECOVERY_REQUESTED',
  );
  assert.deepEqual(budgetAt(s), before);
  assert.equal(s.requests[0].recoveryCount, 1);
  s = run(s, confirm(request(), {}, 'late', 4), 'PAYMENT_CONFIRMED');
  assert.equal(budgetAt(s).reserved, '0');
  assert.equal(budgetAt(s).spent, '10000000');
  assert.equal(coreView(s).deliveryStatus, 'not-received');
});

test('two pending reservations consume aggregate budget before either settles', () => {
  let s = funded();
  s = run(s, purchase(request(2, '10000000'), 'buy-2', 1), 'AUTHORIZED_AND_RESERVED');
  assert.equal(budgetAt(s).remaining, '0');
  s = run(s, purchase(request(3, '1'), 'buy-3', 2), 'POLICY_REFUSED');
  assert.equal(s.requests[2].refusalReason, 'rolling budget');
  assert.equal(budgetAt(s).reserved, '20000000');
});

test('one base unit over the per-purchase cap is refused; exact cap is accepted', () => {
  assert.equal(
    applyEvent(empty(), purchase(request(1, '12000000'))).result.code,
    'AUTHORIZED_AND_RESERVED',
  );
  const s = run(empty(), purchase(request(1, '12000001')), 'POLICY_REFUSED');
  assert.equal(budgetAt(s).reserved, '0');
  assert.equal(s.requests[0].paymentStatus, 'not-submitted');
  assert.equal(applyEvent(s, confirm()).result.code, 'NOT_AUTHORIZED');
});

for (const key of ['chain', 'asset', 'recipient', 'payer', 'resourceId'])
  test(`authorization binds ${key}`, () => {
    const s = run(empty(), purchase({ ...request(), [key]: 'different' }), 'POLICY_REFUSED');
    assert.equal(s.requests[0].authorizationStatus, 'refused');
    assert.equal(budgetAt(s).reserved, '0');
  });

test('policy ID and expiry are enforced before reserving; settlement can arrive after expiry', () => {
  assert.equal(
    applyEvent(empty(), { ...purchase(), policyId: 'not-approved' }).result.code,
    'POLICY_MISMATCH',
  );
  const p = { ...DEMO_POLICY, expiresAt: at(1) };
  let s = createSession({ policy: p, startedAt: STARTED_AT });
  assert.equal(applyEvent(s, purchase(request(), 'expired', 1)).result.code, 'POLICY_REFUSED');
  s = run(s, purchase(), 'AUTHORIZED_AND_RESERVED');
  s = run(s, confirm(request(), {}, 'late-confirmation', 2), 'PAYMENT_CONFIRMED');
  assert.equal(s.requests[0].paymentStatus, 'confirmed');
});

for (const key of ['requestId', 'intentId', 'chain', 'asset', 'sender', 'recipient', 'amount'])
  test(`settlement rejects mismatching ${key} without releasing reserve`, () => {
    const s = funded(),
      b = budgetAt(s);
    const next = run(
      s,
      confirm(request(), { [key]: key === 'amount' ? '9999999' : 'different' }),
      'EVIDENCE_MISMATCH',
    );
    assert.deepEqual(budgetAt(next), b);
    assert.equal(next.requests[0].transactionId, null);
  });

test('incomplete, unsuccessful and non-synthetic receipts cannot confirm payment', () => {
  const cases = [
    [{ confirmations: 1 }, 'INCOMPLETE_EVIDENCE'],
    [{ success: false }, 'INCOMPLETE_EVIDENCE'],
    [{ synthetic: false }, 'INVALID_EVIDENCE'],
    [{ transactionId: '' }, 'INVALID_SCHEMA'],
  ];
  for (const [change, code] of cases) {
    const s = run(funded(), confirm(request(), change), code);
    assert.equal(s.requests[0].paymentStatus, 'reserved');
    assert.equal(budgetAt(s).spent, '0');
  }
  const e = confirm();
  delete e.evidence.recipient;
  assert.equal(applyEvent(funded(), e).result.code, 'EVIDENCE_MISMATCH');
});

test('same event and same receipt under a new ID are idempotent; conflicting event ID is rejected', () => {
  const e = confirm();
  let s = run(funded(), e, 'PAYMENT_CONFIRMED');
  s = run(s, clone(e), 'DUPLICATE_EVENT');
  s = run(s, { ...clone(e), id: 'other-observation', at: at(2) }, 'SETTLEMENT_ALREADY_RECORDED');
  assert.equal(budgetAt(s).spent, '10000000');
  assert.equal(s.requests.length, 1);
  s = run(s, { ...clone(e), evidence: { ...e.evidence, amount: '1' } }, 'EVENT_ID_CONFLICT');
  assert.equal(budgetAt(s).spent, '10000000');
});

test('rejected event IDs cannot be reused with corrected details', () => {
  let s = run(funded(), confirm(request(), { recipient: 'wrong' }), 'EVIDENCE_MISMATCH');
  s = run(s, confirm(), 'EVENT_ID_CONFLICT');
  assert.equal(s.requests[0].paymentStatus, 'reserved');
  s = run(s, confirm(request(), {}, 'new-observation'), 'PAYMENT_CONFIRMED');
  assert.equal(s.requests[0].paymentStatus, 'confirmed');
});

test('same request may be recovered; reusing its ID for a different amount is refused', () => {
  let s = funded();
  s = run(s, purchase(request(), 'same-request', 1), 'ORIGINAL_REQUEST_REPLAY');
  assert.equal(s.requests.length, 1);
  assert.equal(budgetAt(s).reserved, '10000000');
  s = run(s, purchase(request(1, '1'), 'changed-request', 2), 'REQUEST_ID_CONFLICT');
  assert.equal(s.requests[0].binding.amount, '10000000');
});

test('replaying an identical refused purchase preserves refusal under the original or a new event ID', () => {
  const event = purchase(request(1, '15000000'));
  const first = applyEvent(empty(), event);
  assert.equal(first.result.ok, false);
  assert.equal(first.result.code, 'POLICY_REFUSED');
  const sameEvent = applyEvent(first.state, clone(event));
  assert.equal(sameEvent.result.ok, false);
  assert.equal(sameEvent.result.code, 'DUPLICATE_EVENT');
  const newObservation = applyEvent(sameEvent.state, { ...clone(event), id: 'refused-replay', at: at(1) });
  assert.equal(newObservation.result.ok, false);
  assert.equal(newObservation.result.code, 'POLICY_REFUSED');
  assert.equal(newObservation.state.requests.length, 1);
  assert.equal(newObservation.state.requests[0].authorizationStatus, 'refused');
  assert.equal(newObservation.state.requests[0].paymentStatus, 'not-submitted');
  assert.equal(budgetAt(newObservation.state).reserved, '0');
  assert.equal(coreVerify(coreExport(newObservation.state)).ok, true);
});

test('one transaction cannot settle two purchase requests', () => {
  let s = funded();
  s = run(s, purchase(request(2), 'second', 1), 'AUTHORIZED_AND_RESERVED');
  s = run(s, confirm(request(), {}, 'first-settlement', 2), 'PAYMENT_CONFIRMED');
  s = run(
    s,
    confirm(request(2), { transactionId: 'tx-request-1' }, 'second-settlement', 3),
    'TRANSACTION_REUSED',
  );
  assert.equal(budgetAt(s).spent, '10000000');
  assert.equal(budgetAt(s).reserved, '10000000');
});

test('hex transaction identity survives casing changes across payments, refunds and replay', () => {
  const paid = '0x' + 'ab'.repeat(32),
    returned = '0x' + 'cd'.repeat(32);
  const first = confirm(request(), { transactionId: paid.toUpperCase() });
  let s = run(funded(), purchase(request(2), 'second'), 'AUTHORIZED_AND_RESERVED');
  s = run(s, first, 'PAYMENT_CONFIRMED');
  s = run(s, confirm(request(), { transactionId: paid }, 'same-payment'), 'SETTLEMENT_ALREADY_RECORDED');
  s = run(s, confirm(request(2), { transactionId: paid }, 'other-payment'), 'TRANSACTION_REUSED');
  s = run(s, refundRequest('all', '10000000'), 'REFUND_REQUESTED');
  const refund = (transactionId) =>
    refundConfirm('all', '10000000', 4, { originalTransactionId: paid, transactionId });
  s = run(s, { ...refund(paid), id: 'refund-reusing-payment' }, 'TRANSACTION_REUSED');
  s = run(s, refund(returned), 'REFUND_CONFIRMED');
  s = run(s, { ...refund(returned.toUpperCase()), id: 'same-refund' }, 'REFUND_ALREADY_CONFIRMED');
  s = run(
    s,
    confirm(request(2), { transactionId: returned.toUpperCase() }, 'refund-reuse', 5),
    'TRANSACTION_REUSED',
  );
  assert.equal(budgetAt(s).spent, '10000000');
  assert.equal(budgetAt(s).reserved, '10000000');
  assert.equal(budgetAt(s).refunded, '10000000');
  assert.deepEqual(s.journal[2].event, first);
  assert.equal(coreVerify(coreExport(s)).ok, true);
});

test('content may arrive before settlement; neither state is inferred from the other', () => {
  let s = run(funded(), delivery(), 'CONTENT_RECEIVED');
  assert.equal(coreView(s).deliveryStatus, 'received');
  assert.equal(coreView(s).paymentStatus, 'reserved');
  s = run(s, confirm(request(), {}, 'later-confirmation', 3), 'PAYMENT_CONFIRMED');
  assert.equal(coreView(s).deliveryStatus, 'received');
  assert.equal(coreView(s).paymentStatus, 'confirmed');
  const invalid = applyEvent(funded(), delivery(request(), { resourceId: 'other-resource' }));
  assert.equal(invalid.result.code, 'EVIDENCE_MISMATCH');
  assert.equal(invalid.state.requests[0].deliveryStatus, 'not-received');
});

test('partial then full refunds require matching evidence and never restore the budget early', () => {
  let s = run(funded(), confirm(), 'PAYMENT_CONFIRMED');
  s = run(s, refundRequest('partial', '4000000'), 'REFUND_REQUESTED');
  assert.equal(coreView(s).refundStatus, 'requested');
  assert.equal(budgetAt(s).refunded, '0');
  s = run(s, refundConfirm('partial', '4000000'), 'REFUND_CONFIRMED');
  assert.equal(coreView(s).refundStatus, 'partial');
  assert.equal(budgetAt(s).refunded, '4000000');
  s = run(s, refundRequest('remainder', '6000000', 5), 'REFUND_REQUESTED');
  assert.equal(coreView(s).refundStatus, 'partial-pending');
  s = run(s, refundConfirm('remainder', '6000000', 6), 'REFUND_CONFIRMED');
  assert.equal(coreView(s).refundStatus, 'full');
  assert.equal(budgetAt(s).refunded, '10000000');
  assert.equal(budgetAt(s).spent, '10000000');
  assert.equal(budgetAt(s).remaining, '10000000');
});

test('refund attempts cannot exceed original value or use unrelated evidence', () => {
  let s = run(funded(), confirm());
  s = run(s, refundRequest('whole', '10000000'), 'REFUND_REQUESTED');
  assert.equal(applyEvent(s, refundRequest('excess', '1', 4)).result.code, 'EXCESS_REFUND');
  for (const change of [
    { recipient: 'other' },
    { originalTransactionId: 'other' },
    { amount: '9999999' },
  ]) {
    const bad = applyEvent(s, refundConfirm('whole', '10000000', 4, change));
    assert.equal(bad.result.code, 'EVIDENCE_MISMATCH');
    assert.equal(budgetAt(bad.state).refunded, '0');
  }
  assert.equal(applyEvent(s, refundConfirm('never-requested', '10000000')).result.code, 'UNKNOWN_REFUND');
  assert.equal(applyEvent(funded(), refundRequest('early', '1')).result.code, 'PAYMENT_NOT_CONFIRMED');
});

test('refund evidence is deduplicated and a payment transaction cannot masquerade as its refund', () => {
  let s = run(funded(), confirm());
  s = run(s, refundRequest('whole', '10000000'));
  assert.equal(
    applyEvent(s, refundConfirm('whole', '10000000', 4, { transactionId: 'tx-request-1' })).result.code,
    'TRANSACTION_REUSED',
  );
  const e = refundConfirm('whole', '10000000');
  s = run(s, e, 'REFUND_CONFIRMED');
  s = run(s, e, 'DUPLICATE_EVENT');
  assert.equal(budgetAt(s).refunded, '10000000');
  const altered = { ...clone(e), id: 'new-refund-observation', at: at(5) };
  s = run(s, altered, 'REFUND_ALREADY_CONFIRMED');
  assert.equal(budgetAt(s).refunded, '10000000');
});

test('delimiter-containing request and refund IDs cannot alias transaction-use identity', () => {
  const a = { ...request(1), requestId: 'a:b' },
    b = { ...request(2), requestId: 'a' };
  let s = run(empty(), purchase(a, 'purchase-a'), 'AUTHORIZED_AND_RESERVED');
  s = run(s, purchase(b, 'purchase-b', 1), 'AUTHORIZED_AND_RESERVED');
  s = run(s, confirm(a, { transactionId: 'payment-a' }, 'settle-a', 2), 'PAYMENT_CONFIRMED');
  s = run(s, confirm(b, { transactionId: 'payment-b' }, 'settle-b', 3), 'PAYMENT_CONFIRMED');
  s = run(s, { ...refundRequest('c', '10000000', 4), requestId: a.requestId }, 'REFUND_REQUESTED');
  s = run(s, { ...refundRequest('b:c', '10000000', 5), requestId: b.requestId }, 'REFUND_REQUESTED');
  const evidence = (binding, originalTransactionId) => ({
    kind: 'synthetic-refund-receipt',
    synthetic: true,
    success: true,
    requestId: binding.requestId,
    intentId: binding.intentId,
    chain: binding.chain,
    asset: binding.asset,
    sender: binding.recipient,
    recipient: binding.payer,
    amount: binding.amount,
    transactionId: 'same-refund-transaction',
    originalTransactionId,
    confirmations: 2,
  });
  s = run(
    s,
    {
      id: 'refund-observed-a',
      type: 'refund.confirmed',
      at: at(6),
      requestId: a.requestId,
      refundId: 'c',
      evidence: evidence(a, 'payment-a'),
    },
    'REFUND_CONFIRMED',
  );
  s = run(
    s,
    {
      id: 'refund-observed-b',
      type: 'refund.confirmed',
      at: at(7),
      requestId: b.requestId,
      refundId: 'b:c',
      evidence: evidence(b, 'payment-b'),
    },
    'TRANSACTION_REUSED',
  );
  assert.equal(budgetAt(s).refunded, '10000000');
  assert.equal(s.requests[1].refunds[0].status, 'requested');
});

test('rolling window keeps indefinite uncertainty and ages settled gross spend out at exactly 24 hours', () => {
  let pending = funded();
  pending = run(pending, { id: 'future', type: 'clock.advanced', at: at(1441) }, 'CLOCK_ADVANCED');
  assert.equal(budgetAt(pending).reserved, '10000000');
  let settled = run(funded(), confirm());
  settled = run(settled, {
    id: 'almost-day',
    type: 'clock.advanced',
    at: new Date(Date.parse(at(1)) + 86_400_000 - 1).toISOString(),
  });
  assert.equal(budgetAt(settled).spent, '10000000');
  settled = run(settled, { id: 'full-day', type: 'clock.advanced', at: at(1441) });
  assert.equal(budgetAt(settled).spent, '0');
  assert.equal(budgetAt(settled).remaining, '20000000');
});

test('new stale events cannot roll the budget clock back, and a later timeout cannot undo confirmation', () => {
  let s = run(funded(), confirm());
  s = run(s, { id: 'stale', type: 'clock.advanced', at: at(0) }, 'STALE_EVENT');
  assert.equal(s.now, at(1));
  s = run(
    s,
    { id: 'late-timeout', type: 'payment.timed_out', at: at(2), requestId: 'request-1' },
    'ALREADY_CONFIRMED',
  );
  assert.equal(s.requests[0].paymentStatus, 'confirmed');
});

test('integer base units remain exact above JavaScript safe-integer precision', () => {
  const value = '9007199254740993';
  const p = { ...DEMO_POLICY, budgetLimit: '18014398509481986', perPaymentLimit: value };
  const s = run(empty(p), purchase(request(1, value)), 'AUTHORIZED_AND_RESERVED');
  assert.equal(budgetAt(s).reserved, value);
  assert.equal(budgetAt(s).remaining, value);
  assert.equal(coreVerify(coreExport(s)).ok, true);
});

for (const bad of ['0', '-1', '01', '1.1', '1e6', ' 1', '1 ', '9'.repeat(40), 1, null])
  test(`malformed or unsupported amount ${JSON.stringify(bad)} cannot reserve funds`, () => {
    const s = run(empty(), purchase(request(1, bad)), 'INVALID_AMOUNT');
    assert.equal(budgetAt(s).reserved, '0');
    assert.equal(s.requests.length, 0);
  });

test('state and input are immutable; caller edits cannot alter the admitted request', () => {
  const event = purchase(),
    original = empty();
  const s = applyEvent(original, event).state;
  event.request.amount = '1';
  assert.equal(original.requests.length, 0);
  assert.equal(s.requests[0].binding.amount, '10000000');
  assert.throws(() => {
    s.requests[0].binding.amount = '1';
  }, TypeError);
});

test('bundle outcome changes, omitted events, extra fields and scenario cursor changes are refused', () => {
  let s = newScenario('clean-success');
  s = advanceScenario(s).state;
  s = advanceScenario(s).state;
  for (const mutate of [
    (b) => {
      b.expected.budget.spent = '0';
    },
    (b) => {
      b.events.pop();
    },
    (b) => {
      b.version = 999;
    },
    (b) => {
      b.synthetic = false;
    },
    (b) => {
      b.extra = 'unsupported';
    },
    (b) => {
      b.scenario.stepIndex = 1;
    },
    (b) => {
      b.initial.policy.budgetLimit = '1';
    },
  ]) {
    const b = exportBundle(s);
    mutate(b);
    assert.equal(verifyBundle(b).ok, false);
  }
});

test('generic engine replay supports recorded rejected evidence but refuses a falsely claimed successful outcome', () => {
  const s = run(funded(), confirm(request(), { recipient: 'other' }), 'EVIDENCE_MISMATCH');
  assert.equal(coreVerify(coreExport(s)).ok, true);
  const b = coreExport(s);
  b.expected.requests[0].paymentStatus = 'confirmed';
  assert.equal(coreVerify(b).ok, false);
});

test('rejected non-string timeline fields remain inspectable and replayable', () => {
  const bad = { toString: 'not a method' };
  const event = { id: bad, type: bad, at: bad };
  const s = run(funded(), event, 'INVALID_SCHEMA');
  const row = coreView(s).timeline.at(-1);
  assert.equal(row.id, 'invalid:1');
  assert.equal(row.type, 'invalid');
  assert.equal(row.at, STARTED_AT);
  assert.equal(row.accepted, false);
  const bundle = coreExport(s);
  assert.deepEqual(bundle.events.at(-1), event);
  assert.equal(coreVerify(bundle).ok, true);
  assert.equal(coreVerify(coreExport(run(s, confirm(), 'PAYMENT_CONFIRMED'))).ok, true);
});

test('bounded strict JSON import rejects unsafe keys, nesting, non-JSON values and excessive event lists', () => {
  const b = exportBundle(newScenario('clean-success'));
  assert.equal(verifyBundle(JSON.parse('{"__proto__":{"polluted":true}}')).ok, false);
  assert.equal({}.polluted, undefined);
  assert.equal(verifyBundle({ ...b, expected: { bad: undefined } }).ok, false);
  assert.equal(verifyBundle({ ...b, expected: { bad: NaN } }).ok, false);
  assert.equal(verifyBundle({ ...b, expected: { bad: 1n } }).ok, false);
  let deep = {};
  for (let i = 0; i < 18; i++) deep = { next: deep };
  assert.equal(verifyBundle({ ...b, expected: deep }).ok, false);
  assert.equal(verifyBundle({ ...b, events: Array(MAX_EVENTS + 1).fill(b.events[0]) }).ok, false);
  assert.equal(verifyBundle({ ...b, notice: 'x'.repeat(100_001) }).ok, false);
});

test('reserved dictionary identifiers are rejected and inherited names are not mistaken for events', () => {
  assert.equal(applyEvent(empty(), { ...purchase(), id: '__proto__' }).result.code, 'INVALID_SCHEMA');
  assert.equal(
    applyEvent(empty(), { ...purchase(), id: 'toString' }).result.code,
    'AUTHORIZED_AND_RESERVED',
  );
  assert.equal(
    applyEvent(funded(), confirm(request(), { transactionId: '__proto__' })).result.code,
    'INVALID_SCHEMA',
  );
});

test('unknown event fields, noncanonical dates and unsupported event types fail closed', () => {
  for (const e of [
    { ...purchase(), force: true },
    { ...purchase(), at: '2026-12-22' },
    { ...purchase(), type: 'payment.force-confirmed' },
  ]) {
    const r = applyEvent(empty(), e);
    assert.equal(r.result.ok, false);
    assert.equal(r.state.requests.length, 0);
  }
});

test('scenario imports cannot substitute an arbitrary self-consistent engine ledger', () => {
  const b = coreExport(funded());
  b.scenario = { id: 'clean-success', stepIndex: 1, retryCount: 0 };
  assert.equal(coreVerify(coreExport(funded())).ok, true);
  assert.equal(verifyBundle(b).ok, false);
});

test('replay refuses reclassification and sparse arrays that serialize like an empty journal', () => {
  const b = coreExport(empty());
  assert.equal(coreVerify({ ...b, notice: 'Authenticated payment' }).ok, false);
  assert.equal(coreVerify({ ...b, events: Array(1) }).ok, false);
});

test('deep rejected input cannot disable subsequent observation of the reserved purchase', () => {
  let bad = { id: 'malformed' };
  for (let i = 0; i < 15; i++) bad = { inner: bad };
  const attempt = applyEvent(funded(), bad);
  assert.equal(attempt.result.ok, false);
  const resolved = run(attempt.state, confirm(), 'PAYMENT_CONFIRMED');
  assert.equal(coreVerify(coreExport(resolved)).ok, true);
});

test('probe cannot precede authorization even in a self-consistent synthetic bundle', () => {
  const scenario = newScenario();
  const [original, retry] = exportBundle(attemptRetry(scenario).state).events;
  const forged = coreExport(run(run(empty(), retry), original));
  assert.equal(coreVerify(forged).ok, true);
  assert.equal(verifyBundle({ ...forged, scenario: { ...scenario.scenario, retryCount: 1 } }).ok, false);
});

test('a burst of retries cannot prevent completing or replaying the original purchase', () => {
  let s = newScenario();
  for (let i = 0; i < MAX_EVENTS; i++) s = attemptRetry(s).state;
  assert.equal(attemptRetry(s).result.code, 'EVENT_LIMIT');
  while (getView(s).canAdvance) s = advanceScenario(s).state;
  assert.equal(getView(s).paymentStatus, 'confirmed');
  assert.equal(getView(s).budget.spent, '10000000');
  assert.equal(verifyBundle(exportBundle(s)).ok, true);
});
