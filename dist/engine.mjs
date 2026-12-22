/**
 * Synthetic payment outcome engine. No signing, RPC, custody or real payments.
 * Evidence checks establish fixture consistency, never external authenticity.
 */
export const ENGINE_VERSION = 1;
export const MAX_EVENTS = 500;
const NOTICE =
  'Wholly synthetic. Replay checks internal consistency only; this file is not authenticated evidence of a real payment.';
const MAX_AMOUNT = (1n << 128n) - 1n;
const DAY = 86_400_000;
const TYPES = new Set([
  'purchase.requested',
  'payment.timed_out',
  'payment.recovery_requested',
  'payment.confirmed',
  'content.received',
  'refund.requested',
  'refund.confirmed',
  'clock.advanced',
]);

export class ValidationError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ValidationError';
    this.code = code;
  }
}
const fail = (code, message) => {
  throw new ValidationError(code, message);
};
function object(value, name) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    fail('INVALID_SCHEMA', `${name} must be an object.`);
}
function text(value, name) {
  if (typeof value !== 'string' || !value.length || value.length > 2000)
    fail('INVALID_SCHEMA', `${name} must be a nonempty string of at most 2,000 characters.`);
  return value;
}
function identifier(value, name) {
  text(value, name);
  if (['__proto__', 'constructor', 'prototype'].includes(value))
    fail('INVALID_SCHEMA', `${name} is a reserved identifier.`);
  return value;
}
function integer(value, name, min = 0, max = 1_000_000) {
  if (!Number.isSafeInteger(value) || value < min || value > max)
    fail('INVALID_SCHEMA', `${name} is outside its integer range.`);
  return value;
}
export function amount(value, name = 'amount', zero = true) {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,38})$/.test(value))
    fail('INVALID_AMOUNT', `${name} must be a canonical decimal base-unit string.`);
  const n = BigInt(value);
  if (n > MAX_AMOUNT || (!zero && n === 0n))
    fail('INVALID_AMOUNT', `${name} is outside its supported range.`);
  return n;
}
function time(value, name) {
  text(value, name);
  const n = Date.parse(value);
  if (!Number.isFinite(n) || new Date(n).toISOString() !== value)
    fail('INVALID_TIME', `${name} must be a canonical UTC ISO timestamp.`);
  return n;
}
function exactKeys(value, allowed, name) {
  object(value, name);
  for (const key of Object.keys(value))
    if (!allowed.includes(key)) fail('INVALID_SCHEMA', `${name} contains unsupported field ${key}.`);
}
// Bound work during traversal as well as at the file boundary. Charge each
// occurrence separately, including repeated references in programmatic inputs.
export function canonical(value, depth = 0, limit = 2_000_000) {
  function take(text) {
    limit -= text.length;
    if (limit < 0) fail('INPUT_TOO_LARGE', 'Canonical input exceeds its size limit.');
    return text;
  }
  function encode(v, level) {
    if (level > 16) fail('INPUT_TOO_DEEP', 'Input nesting exceeds 16 levels.');
    if (v === null || typeof v === 'boolean') return take(JSON.stringify(v));
    if (typeof v === 'string') {
      if (v.length > 100_000) fail('INPUT_TOO_LARGE', 'A string is too long.');
      return take(JSON.stringify(v));
    }
    if (typeof v === 'number') {
      if (!Number.isSafeInteger(v)) fail('INVALID_SCHEMA', 'Only safe integer JSON numbers are accepted.');
      return take(String(v));
    }
    if (Array.isArray(v)) {
      if (v.length > 2_000) fail('INPUT_TOO_LARGE', 'An array is too long.');
      const keys = Object.keys(v);
      if (keys.length !== v.length || keys.some((k, i) => k !== String(i)))
        fail('INVALID_SCHEMA', 'Only dense JSON arrays are accepted.');
      take('[]' + ','.repeat(Math.max(0, v.length - 1)));
      return '[' + v.map((x) => encode(x, level + 1)).join(',') + ']';
    }
    object(v, 'JSON input');
    const keys = Object.keys(v);
    if (keys.length > 1_000) fail('INPUT_TOO_LARGE', 'An object has too many fields.');
    take('{}' + ','.repeat(Math.max(0, keys.length - 1)));
    return (
      '{' +
      keys
        .sort()
        .map((key) => {
          if (['__proto__', 'constructor', 'prototype'].includes(key))
            fail('INVALID_SCHEMA', 'Unsafe object key.');
          if (key.length > 100_000) fail('INPUT_TOO_LARGE', 'A key is too long.');
          return take(JSON.stringify(key) + ':') + encode(v[key], level + 1);
        })
        .join(',') +
      '}'
    );
  }
  return encode(value, depth);
}
export const clone = (value) => JSON.parse(canonical(value));
export function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}
function validatePolicy(p) {
  exactKeys(
    p,
    [
      'id',
      'allowedChain',
      'allowedAsset',
      'allowedRecipient',
      'allowedPayer',
      'allowedResource',
      'perPaymentLimit',
      'budgetLimit',
      'expiresAt',
      'minimumConfirmations',
      'rollingWindowMs',
    ],
    'policy',
  );
  for (const k of [
    'id',
    'allowedChain',
    'allowedAsset',
    'allowedRecipient',
    'allowedPayer',
    'allowedResource',
  ])
    text(p[k], `policy.${k}`);
  amount(p.perPaymentLimit, 'perPaymentLimit', false);
  amount(p.budgetLimit, 'budgetLimit', false);
  time(p.expiresAt, 'policy.expiresAt');
  integer(p.minimumConfirmations, 'minimumConfirmations', 1, 1_000_000);
  if (p.rollingWindowMs !== DAY)
    fail('INVALID_POLICY', 'This demonstrator supports a 24-hour rolling window.');
}
export function validateBinding(b) {
  exactKeys(
    b,
    ['intentId', 'requestId', 'chain', 'asset', 'payer', 'recipient', 'amount', 'resourceId', 'purpose'],
    'request',
  );
  for (const k of [
    'intentId',
    'requestId',
    'chain',
    'asset',
    'payer',
    'recipient',
    'resourceId',
    'purpose',
  ])
    text(b[k], `request.${k}`);
  amount(b.amount, 'request.amount', false);
}
export function createSession({ policy, startedAt }) {
  validatePolicy(policy);
  time(startedAt, 'startedAt');
  const initial = { policy: clone(policy), startedAt };
  return freeze({
    version: ENGINE_VERSION,
    synthetic: true,
    initial,
    now: startedAt,
    requests: [],
    transactionUses: {},
    seen: {},
    journal: [],
    lastResult: {
      ok: true,
      code: 'READY',
      message: 'Wholly synthetic fixture. No wallet is connected and no money moves.',
    },
  });
}
export function budgetAt(state, at = state.now) {
  const now = time(at, 'budget time');
  let reserved = 0n,
    spent = 0n,
    refunded = 0n;
  for (const r of state.requests) {
    if (['reserved', 'uncertain'].includes(r.paymentStatus)) reserved += amount(r.binding.amount);
    if (r.paymentStatus === 'confirmed' && now - time(r.confirmedAt, 'confirmedAt') < DAY)
      spent += amount(r.binding.amount);
    for (const f of r.refunds) if (f.status === 'confirmed') refunded += amount(f.amount);
  }
  const limit = amount(state.initial.policy.budgetLimit);
  return {
    limit: String(limit),
    reserved: String(reserved),
    spent: String(spent),
    remaining: String(limit > reserved + spent ? limit - reserved - spent : 0n),
    refunded: String(refunded),
    decimals: 6,
    symbol: 'USDC',
  };
}
function findRequest(state, id) {
  text(id, 'requestId');
  const r = state.requests.find((x) => x.binding.requestId === id);
  if (!r) fail('UNKNOWN_REQUEST', 'Recover the original known request; this request ID is unknown.');
  if (r.authorizationStatus !== 'approved')
    fail('NOT_AUTHORIZED', 'This request did not pass authorization.');
  return r;
}
const identical = (a, b) => canonical(a) === canonical(b);
// Keep the supplied spelling in the journal. Only hex transfer identifiers
// represent bytes and compare without regard to case, as in the coordinator.
const transactionKey = (id) =>
  typeof id === 'string' && /^0x[0-9a-f]+$/i.test(id) ? id.toLowerCase() : id;
function receipt(e, r, policy, kind, expectedAmount, refund = false) {
  exactKeys(
    e,
    [
      'kind',
      'synthetic',
      'success',
      'requestId',
      'intentId',
      'chain',
      'asset',
      'sender',
      'recipient',
      'amount',
      'transactionId',
      'confirmations',
      'originalTransactionId',
    ],
    'receipt',
  );
  if (e.kind !== kind || e.synthetic !== true)
    fail('INVALID_EVIDENCE', 'Only explicitly synthetic receipt fixtures are accepted.');
  if (e.success !== true) fail('INCOMPLETE_EVIDENCE', 'A successful settlement receipt is required.');
  integer(e.confirmations, 'confirmations', 0);
  if (e.confirmations < policy.minimumConfirmations)
    fail(
      'INCOMPLETE_EVIDENCE',
      'The receipt has insufficient fixture confirmations. Keep the reservation.',
    );
  identifier(e.transactionId, 'transactionId');
  amount(e.amount, 'receipt.amount', false);
  const expected = {
    requestId: r.binding.requestId,
    intentId: r.binding.intentId,
    chain: r.binding.chain,
    asset: r.binding.asset,
    sender: refund ? r.binding.recipient : r.binding.payer,
    recipient: refund ? r.binding.payer : r.binding.recipient,
    amount: expectedAmount,
  };
  for (const [key, value] of Object.entries(expected))
    if (e[key] !== value)
      fail('EVIDENCE_MISMATCH', `Receipt ${key} does not match this authorized request.`);
  if (refund && transactionKey(e.originalTransactionId) !== r.transactionId)
    fail('EVIDENCE_MISMATCH', 'Refund is not bound to the original payment transaction.');
  if (!refund && e.originalTransactionId !== undefined)
    fail('INVALID_EVIDENCE', 'A payment receipt must not contain a refund linkage.');
  return transactionKey(e.transactionId);
}
function useTransaction(state, transactionId, purpose) {
  const old = Object.hasOwn(state.transactionUses, transactionId)
    ? state.transactionUses[transactionId]
    : null;
  if (old && old !== purpose)
    fail('TRANSACTION_REUSED', 'A transaction cannot be evidence for two different payments or refunds.');
  state.transactionUses[transactionId] = purpose;
}
function reduce(state, e) {
  const p = state.initial.policy;
  if (e.type === 'clock.advanced')
    return [
      'CLOCK_ADVANCED',
      'The simulation clock advanced. Uncertain reservations remain held; only old confirmed spend ages out.',
    ];
  if (e.type === 'purchase.requested') {
    validateBinding(e.request);
    if (e.policyId !== p.id) fail('POLICY_MISMATCH', 'The request is not bound to this approved policy.');
    const b = e.request;
    const existingId = state.requests.find((r) => r.binding.requestId === b.requestId);
    if (existingId) {
      if (!identical(existingId.binding, b))
        fail('REQUEST_ID_CONFLICT', 'This request ID is already bound to different payment details.');
      if (existingId.authorizationStatus === 'refused')
        return [
          'POLICY_REFUSED',
          `The original request remains refused: ${existingId.refusalReason}. No authorization, submission or reservation was created.`,
        ];
      return [
        'ORIGINAL_REQUEST_REPLAY',
        'The original request is reused. No second purchase or reservation was created.',
      ];
    }
    if (state.requests.some((r) => r.binding.intentId === b.intentId))
      fail(
        'INTENT_ALREADY_EXISTS',
        'A request already exists for this intent. Recover that original request; a second purchase is blocked.',
      );
    const record = {
      binding: clone(b),
      authorizationStatus: 'approved',
      paymentStatus: 'reserved',
      deliveryStatus: 'not-received',
      transactionId: null,
      confirmedAt: null,
      refunds: [],
      recoveryCount: 0,
      deliveryEvidence: null,
    };
    const checks = [
      [b.chain === p.allowedChain, 'chain'],
      [b.asset === p.allowedAsset, 'asset'],
      [b.recipient === p.allowedRecipient, 'recipient'],
      [b.payer === p.allowedPayer, 'payer'],
      [b.resourceId === p.allowedResource, 'resource'],
      [time(e.at, 'at') < time(p.expiresAt, 'expiry'), 'expiry'],
      [amount(b.amount) <= amount(p.perPaymentLimit), 'per-payment limit'],
      [amount(b.amount) <= amount(budgetAt(state).remaining), 'rolling budget'],
    ];
    const refused = checks.find(([ok]) => !ok);
    if (refused) {
      record.authorizationStatus = 'refused';
      record.paymentStatus = 'not-submitted';
      record.refusalReason = refused[1];
      state.requests.push(record);
      return [
        'POLICY_REFUSED',
        `Authorization refused: ${refused[1]}. Nothing was submitted and no funds were reserved.`,
      ];
    }
    state.requests.push(record);
    return [
      'AUTHORIZED_AND_RESERVED',
      'The exact request is authorized and its full amount is reserved against the rolling budget.',
    ];
  }
  const r = findRequest(state, e.requestId);
  if (e.type === 'payment.timed_out') {
    if (r.paymentStatus === 'confirmed')
      return [
        'ALREADY_CONFIRMED',
        'The existing confirmed receipt is preserved; a timeout cannot undo it.',
      ];
    r.paymentStatus = 'uncertain';
    return [
      'SETTLEMENT_UNCERTAIN',
      'A timeout is not proof of nonpayment. Keep the reservation and recover the original request.',
    ];
  }
  if (e.type === 'payment.recovery_requested') {
    r.recoveryCount += 1;
    return [
      'RECOVERY_REQUESTED',
      'Recovery observes the original request. It does not sign, submit or authorize a replacement purchase.',
    ];
  }
  if (e.type === 'payment.confirmed') {
    const transactionId = receipt(e.evidence, r, p, 'synthetic-payment-receipt', r.binding.amount);
    if (r.paymentStatus === 'confirmed') {
      if (r.transactionId !== transactionId)
        fail(
          'CONFLICTING_SETTLEMENT',
          'A different payment transaction is already recorded. Reconcile manually.',
        );
      return [
        'SETTLEMENT_ALREADY_RECORDED',
        'The matching payment is already recorded. No second debit or budget charge was added.',
      ];
    }
    useTransaction(state, transactionId, canonical(['payment', r.binding.requestId]));
    r.paymentStatus = 'confirmed';
    r.transactionId = transactionId;
    r.confirmedAt = e.at;
    return [
      'PAYMENT_CONFIRMED',
      'Matching synthetic settlement evidence converts the reservation into gross confirmed spend. Delivery is a separate status.',
    ];
  }
  if (e.type === 'content.received') {
    const v = e.evidence;
    exactKeys(
      v,
      ['kind', 'synthetic', 'requestId', 'intentId', 'resourceId', 'deliveryId', 'status', 'resultSummary'],
      'delivery evidence',
    );
    if (v.synthetic !== true || v.kind !== 'synthetic-delivery-receipt' || v.status !== 'delivered')
      fail('INVALID_EVIDENCE', 'An explicitly synthetic delivered-result record is required.');
    for (const key of ['requestId', 'intentId', 'resourceId'])
      if (v[key] !== r.binding[key])
        fail('EVIDENCE_MISMATCH', `Delivery ${key} does not match the purchased resource.`);
    text(v.deliveryId, 'deliveryId');
    text(v.resultSummary, 'resultSummary');
    if (r.deliveryEvidence && !identical(r.deliveryEvidence, v))
      fail('CONFLICTING_DELIVERY', 'Different delivery evidence is already recorded.');
    r.deliveryStatus = 'received';
    r.deliveryEvidence = clone(v);
    return [
      'CONTENT_RECEIVED',
      'The matching synthetic result was received. This establishes recorded delivery, not content quality or external truth.',
    ];
  }
  if (e.type === 'refund.requested') {
    if (r.paymentStatus !== 'confirmed')
      fail('PAYMENT_NOT_CONFIRMED', 'A refund request requires a recorded confirmed payment.');
    text(e.refundId, 'refundId');
    amount(e.amount, 'refund.amount', false);
    const old = r.refunds.find((f) => f.id === e.refundId);
    if (old) {
      if (old.amount !== e.amount) fail('REFUND_ID_CONFLICT', 'Refund ID is bound to a different amount.');
      return ['REFUND_ALREADY_REQUESTED', 'The original refund request is retained.'];
    }
    const allocated = r.refunds.reduce((n, f) => n + amount(f.amount), 0n);
    if (allocated + amount(e.amount) > amount(r.binding.amount))
      fail('EXCESS_REFUND', 'Requested refunds exceed the recorded purchase amount.');
    r.refunds.push({ id: e.refundId, amount: e.amount, status: 'requested', transactionId: null });
    return [
      'REFUND_REQUESTED',
      'A refund was requested. Money is not marked returned until matching refund settlement evidence arrives.',
    ];
  }
  if (e.type === 'refund.confirmed') {
    text(e.refundId, 'refundId');
    const f = r.refunds.find((x) => x.id === e.refundId);
    if (!f) fail('UNKNOWN_REFUND', 'No matching refund request exists.');
    const transactionId = receipt(e.evidence, r, p, 'synthetic-refund-receipt', f.amount, true);
    if (f.status === 'confirmed') {
      if (f.transactionId !== transactionId)
        fail('CONFLICTING_REFUND', 'This refund already has a different settled transaction.');
      return ['REFUND_ALREADY_CONFIRMED', 'The matching refund is already recorded.'];
    }
    useTransaction(state, transactionId, canonical(['refund', r.binding.requestId, f.id]));
    f.status = 'confirmed';
    f.transactionId = transactionId;
    return [
      'REFUND_CONFIRMED',
      'Matching synthetic evidence records returned funds. The original gross spend still counts against its rolling budget.',
    ];
  }
  fail('UNKNOWN_EVENT', 'Unsupported event type.');
}
export function validateEvent(e) {
  exactKeys(
    e,
    ['id', 'type', 'at', 'requestId', 'request', 'policyId', 'evidence', 'refundId', 'amount'],
    'event',
  );
  identifier(e.id, 'event.id');
  text(e.type, 'event.type');
  time(e.at, 'event.at');
  if (!TYPES.has(e.type)) fail('UNKNOWN_EVENT', 'Unsupported event type.');
  const byType = {
    'purchase.requested': ['request', 'policyId'],
    'payment.timed_out': ['requestId'],
    'payment.recovery_requested': ['requestId'],
    'payment.confirmed': ['requestId', 'evidence'],
    'content.received': ['requestId', 'evidence'],
    'refund.requested': ['requestId', 'refundId', 'amount'],
    'refund.confirmed': ['requestId', 'refundId', 'evidence'],
    'clock.advanced': [],
  };
  exactKeys(e, ['id', 'type', 'at', ...byType[e.type]], 'event');
  for (const key of byType[e.type]) if (!(key in e)) fail('INVALID_SCHEMA', `Event lacks ${key}.`);
}
export function applyEvent(state, input) {
  if (state?.version !== ENGINE_VERSION || state.synthetic !== true || !Array.isArray(state.journal))
    fail('INVALID_STATE', 'Use a session created by this engine or a verified replay bundle.');
  if (state.journal.length >= MAX_EVENTS)
    return {
      state,
      result: {
        ok: false,
        code: 'EVENT_LIMIT',
        message: `Fixture journals are limited to ${MAX_EVENTS} attempts.`,
      },
    };
  let encoded, e;
  try {
    encoded = canonical(input, 2, 30_000);
    e = JSON.parse(encoded);
  } catch (error) {
    return { state, result: { ok: false, code: error.code || 'INVALID_SCHEMA', message: error.message } };
  }
  // Prior journal entries are immutable. Copy only the branches a transition
  // may write; a rejected event must never poison the next state clone.
  const draft = () => ({ ...state, journal: [...state.journal], seen: { ...state.seen } });
  let next = draft(),
    result;
  const seen = typeof e?.id === 'string' && Object.hasOwn(state.seen, e.id) ? state.seen[e.id] : null;
  try {
    if (seen) {
      if (seen.encoded !== encoded)
        fail('EVENT_ID_CONFLICT', 'This event ID has already been used with different contents.');
      result = {
        ok: seen.ok,
        code: 'DUPLICATE_EVENT',
        message:
          'An identical callback was already processed. All financial and delivery state is unchanged.',
      };
    } else {
      validateEvent(e);
      if (time(e.at, 'at') < time(state.now, 'now'))
        fail('STALE_EVENT', 'New events cannot move the observed clock backwards.');
      next.now = e.at;
      next.transactionUses = { ...state.transactionUses };
      next.requests = state.requests.map((r) => ({ ...r, refunds: r.refunds.map((f) => ({ ...f })) }));
      const [code, message] = reduce(next, e);
      result = { ok: code !== 'POLICY_REFUSED', code, message };
    }
  } catch (error) {
    next = draft(); // Rejected evidence must not leave partially updated state.
    result = { ok: false, code: error.code || 'INVALID_SCHEMA', message: error.message };
  }
  if (
    typeof e?.id === 'string' &&
    !seen &&
    e.id.length <= 2000 &&
    !['__proto__', 'constructor', 'prototype'].includes(e.id)
  )
    next.seen[e.id] = { encoded, ok: result.ok };
  next.journal.push({ event: e, accepted: result.ok, code: result.code, message: result.message });
  next.lastResult = result;
  next.journalChars = (state.journalChars || 0) + encoded.length;
  // Allow room for the snapshot and indexes. Check the actual encoded
  // envelope for large journals before admitting a non-exportable attempt.
  if (next.journalChars > 400_000) {
    try {
      canonical(bundleFor(next));
    } catch (error) {
      return { state, result: { ok: false, code: error.code, message: error.message } };
    }
  }
  return { state: freeze(next), result: freeze(result) };
}
export function refundStatus(r) {
  if (!r || !r.refunds.length) return 'none';
  const total = r.refunds
    .filter((f) => f.status === 'confirmed')
    .reduce((n, f) => n + amount(f.amount), 0n);
  if (total === amount(r.binding.amount)) return 'full';
  if (r.refunds.some((f) => f.status === 'requested')) return total > 0n ? 'partial-pending' : 'requested';
  return total > 0n ? 'partial' : 'none';
}
export function getView(state) {
  const r = state.requests[0];
  const p = state.initial.policy;
  const rejected = state.journal.filter((x) => !x.accepted);
  // Rejected attempts retain their original JSON. Never coerce an arbitrary
  // object when preparing its display fields.
  const display = (value, fallback = 'invalid') =>
    typeof value === 'string' && value.length && value.length <= 2000 ? value : fallback;
  return {
    synthetic: true,
    authorizationStatus: r?.authorizationStatus || 'not-requested',
    paymentStatus: r?.paymentStatus || 'not-submitted',
    deliveryStatus: r?.deliveryStatus || 'not-received',
    refundStatus: refundStatus(r),
    retryAllowed: !r,
    budget: budgetAt(state),
    request: r ? clone(r.binding) : null,
    policy: clone(p),
    transactionId: r?.transactionId || null,
    recoveryCount: r?.recoveryCount || 0,
    timeline: state.journal.map(({ event, accepted, code, message }, i) => ({
      id: `${display(event?.id)}:${i}`,
      type: display(event?.type),
      at: display(event?.at, state.now),
      accepted,
      code,
      message,
    })),
    checks: [
      {
        label: 'Exact authorization',
        status: r?.authorizationStatus === 'approved' ? 'pass' : r ? 'fail' : 'pending',
        detail:
          r?.authorizationStatus === 'refused'
            ? `Refused: ${r.refusalReason}.`
            : 'Chain, token, payer, recipient, amount and resource are bound to one request.',
      },
      {
        label: 'Settlement evidence',
        status: r?.paymentStatus === 'confirmed' ? 'pass' : 'pending',
        detail:
          r?.paymentStatus === 'confirmed'
            ? 'Matching synthetic receipt recorded.'
            : 'No complete matching receipt yet. A timeout does not prove nonpayment.',
      },
      {
        label: 'Delivery evidence',
        status: r?.deliveryStatus === 'received' ? 'pass' : 'pending',
        detail:
          r?.deliveryStatus === 'received'
            ? 'Matching synthetic result received; quality is not assessed.'
            : 'Payment confirmation alone does not establish delivery.',
      },
      {
        label: 'Rejected inputs',
        status: rejected.length ? 'fail' : 'pass',
        detail: rejected.length
          ? `${rejected.length} attempted input(s) refused; see timeline.`
          : 'No input has been refused in this run.',
      },
      {
        label: 'Replay scope',
        status: 'pass',
        detail:
          'Deterministic fixture consistency only. No external authenticity or real chain state is verified.',
      },
    ],
    resultMessage: state.lastResult.message,
  };
}
function snapshot(state) {
  return {
    now: state.now,
    requests: state.requests,
    transactionUses: state.transactionUses,
    lastResult: state.lastResult,
    outcomes: state.journal.map(({ accepted, code }) => ({ accepted, code })),
    budget: budgetAt(state),
  };
}
function bundleFor(state) {
  return {
    format: 'ground-truth-payment-lab',
    version: ENGINE_VERSION,
    synthetic: true,
    notice: NOTICE,
    initial: state.initial,
    events: state.journal.map((j) => j.event),
    expected: snapshot(state),
  };
}
export function exportBundle(state) {
  return clone(bundleFor(state));
}
export function verifyBundle(input) {
  try {
    const encoded = canonical(input);
    const b = JSON.parse(encoded);
    exactKeys(b, ['format', 'version', 'synthetic', 'notice', 'initial', 'events', 'expected'], 'bundle');
    if (b.format !== 'ground-truth-payment-lab' || b.version !== ENGINE_VERSION || b.synthetic !== true)
      fail('INVALID_BUNDLE', 'Unsupported or non-synthetic bundle.');
    if (b.notice !== NOTICE) fail('INVALID_BUNDLE', 'The synthetic scope notice is missing or altered.');
    exactKeys(b.initial, ['policy', 'startedAt'], 'initial');
    if (!Array.isArray(b.events) || b.events.length > MAX_EVENTS)
      fail('EVENT_LIMIT', 'Invalid event list or too many events.');
    let state = createSession(b.initial);
    for (const event of b.events) {
      const applied = applyEvent(state, event);
      if (applied.state.journal.length !== state.journal.length + 1)
        fail('INVALID_BUNDLE', 'An event cannot be replayed into the journal.');
      state = applied.state;
    }
    if (!identical(snapshot(state), b.expected))
      fail('REPLAY_MISMATCH', 'The claimed outcome differs from deterministic replay.');
    return { ok: true, errors: [], state, view: getView(state) };
  } catch (error) {
    return { ok: false, errors: [`${error.code || 'INVALID_SCHEMA'}: ${error.message}`] };
  }
}
