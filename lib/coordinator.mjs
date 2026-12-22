// One immutable policy and trust domain per SQLite file. Node only.
import { DatabaseSync } from 'node:sqlite';
import {
  amount,
  applyEvent,
  canonical,
  clone,
  createSession,
  freeze,
  validateBinding,
  validateEvent,
} from '../dist/engine.mjs';
import { isRecoveryObservation, validateRecovery } from './recovery.mjs';

const schema = `
  CREATE TABLE IF NOT EXISTS book (
    singleton INTEGER PRIMARY KEY CHECK (singleton=1),
    mode TEXT NOT NULL, policy TEXT NOT NULL, lastMs INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS purchases (
    requestId TEXT PRIMARY KEY,
    intentId TEXT UNIQUE NOT NULL,
    request TEXT NOT NULL, recovery TEXT NOT NULL, amount TEXT NOT NULL,
    createdMs INTEGER NOT NULL, claimedMs INTEGER, settledMs INTEGER,
    status TEXT NOT NULL CHECK(status IN ('reserved','uncertain','confirmed','observed','not-submitted')),
    refusal TEXT, transferRef TEXT UNIQUE, delivery TEXT,
    CHECK ((status IN ('confirmed','observed')) = (settledMs IS NOT NULL)),
    CHECK (settledMs IS NULL OR transferRef IS NOT NULL)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS events (
    seq INTEGER PRIMARY KEY, id TEXT UNIQUE, type TEXT NOT NULL,
    requestId TEXT NOT NULL, at TEXT NOT NULL, ok INTEGER NOT NULL,
    code TEXT NOT NULL, data TEXT NOT NULL
  ) STRICT;
`;

const iso = (ms) => (ms === null ? null : new Date(ms).toISOString());
const accept = (code) => ({ ok: true, code });
const refuse = (code) => ({ ok: false, code });
const validId = (s) =>
  typeof s === 'string' &&
  /^[A-Za-z0-9_.:-]{1,256}$/.test(s) &&
  !['__proto__', 'prototype', 'constructor'].includes(s);
const txKey = (s) => (/^0x[0-9a-f]+$/i.test(s) ? s.toLowerCase() : s);

function resource(value) {
  if (validId(value)) return;
  const url = new URL(value);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.href !== value
  )
    throw new Error('Expected a public HTTPS resource');
}

function normalize(input, fields) {
  const copy = clone(input);
  for (const key of fields) {
    if (!validId(copy[key])) throw new Error('Invalid identifier');
    if (/^0x[0-9a-f]{40}$/i.test(copy[key])) copy[key] = copy[key].toLowerCase();
  }
  return copy;
}

// Unknown fields never enter the durable journal, even for refused input.
function notification(input) {
  const e = clone(input);
  validateEvent(e);
  if (!validId(e.requestId) || !validId(e.id)) throw new Error('Invalid event identity');
  if (e.type === 'payment.timed_out') return e;
  if (e.type !== 'payment.confirmed') throw new Error('Unsupported callback');
  const v = e.evidence;
  const ids = ['requestId', 'intentId', 'kind', 'chain', 'asset', 'sender', 'recipient', 'transactionId'];
  const allowed = [...ids, 'amount', 'confirmations', 'synthetic', 'success'];
  if (
    !v ||
    Object.keys(v).some((k) => !allowed.includes(k)) ||
    !ids.every((k) => validId(v[k])) ||
    !Number.isSafeInteger(v.confirmations) ||
    typeof v.success !== 'boolean' ||
    typeof v.synthetic !== 'boolean'
  )
    throw new Error('Invalid receipt');
  amount(v.amount, 'receipt.amount', false);
  e.evidence = normalize(v, ['asset', 'sender', 'recipient']);
  return e;
}

export class Coordinator {
  #db;
  #clock;
  #policy;
  #mode;
  #client;
  #rpcUrl;

  constructor({ path, policy, mode, clock = Date.now, client, rpcUrl }) {
    if (!['synthetic', 'provider'].includes(mode)) throw new Error('Explicit mode required');
    const normalized = normalize(policy, ['allowedAsset', 'allowedRecipient', 'allowedPayer']);
    if (!validId(normalized.id) || !validId(normalized.allowedChain))
      throw new Error('Invalid policy identifier');
    resource(normalized.allowedResource);
    this.#policy = createSession({ policy: normalized, startedAt: iso(0) }).initial.policy;
    this.#mode = mode;
    this.#clock = clock;
    this.#client = client;
    this.#rpcUrl = rpcUrl;
    this.#db = new DatabaseSync(path);
    try {
      this.#db.exec('PRAGMA busy_timeout=10000; PRAGMA synchronous=FULL; BEGIN IMMEDIATE;');
      this.#db.exec(schema);
      const encoded = canonical(this.#policy);
      this.#db.prepare('INSERT OR IGNORE INTO book VALUES(1,?,?,0)').run(mode, encoded);
      const book = this.#db.prepare('SELECT * FROM book').get();
      if (book.mode !== mode || book.policy !== encoded)
        throw new Error('Policy or mode differs from this ledger');
      this.#db.exec('COMMIT');
    } catch (error) {
      this.#db.close(); // SQLite rolls back an open transaction on close.
      throw error;
    }
  }

  close() {
    this.#db.close();
  }

  #transaction(work, write = true) {
    this.#db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    try {
      // Read the trusted host clock *after* acquiring the lock. Callback times
      // never determine policy expiry, release a hold or age out confirmed spend.
      const { lastMs } = this.#db.prepare('SELECT lastMs FROM book').get();
      const now = this.#clock();
      if (!Number.isSafeInteger(now) || now < lastMs || now > 8.64e15)
        throw new Error('Invalid or regressed ledger clock');
      if (write) this.#db.prepare('UPDATE book SET lastMs=?').run(now);
      const result = work(now);
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  #budget(now) {
    const cutoff = now - this.#policy.rollingWindowMs;
    const rows = this.#db
      .prepare(
        `SELECT amount, settledMs FROM purchases
      WHERE status IN ('reserved','uncertain') OR settledMs > ?`,
      )
      .iterate(cutoff);
    let reserved = 0n,
      spent = 0n;
    for (const row of rows) {
      if (row.settledMs === null) reserved += BigInt(row.amount);
      else spent += BigInt(row.amount);
    }
    const limit = this.#policy.budgetLimit;
    const left = BigInt(limit) - reserved - spent;
    return {
      limit,
      reserved: String(reserved),
      spent: String(spent),
      remaining: String(left > 0n ? left : 0n),
    };
  }

  // Enter the transition and append its outcome under the same write lock.
  #record(type, requestId, data, change, id = null) {
    const body = canonical(data);
    return this.#transaction((now) => {
      const seen = id && this.#db.prepare('SELECT * FROM events WHERE id=?').get(id);
      if (seen && seen.data === body && seen.type === type && seen.requestId === requestId)
        return { ok: Boolean(seen.ok), code: 'DUPLICATE_EVENT' };
      const result = seen ? refuse('EVENT_ID_CONFLICT') : change(now, this.get(requestId));
      // Conflicts retain the disputed ID in the submitted data and cannot
      // replace the first event, even if its outcome was a refusal.
      this.#db
        .prepare(
          `INSERT INTO events (id,type,requestId,at,ok,code,data)
        VALUES(?,?,?,?,?,?,?)`,
        )
        .run(seen ? null : id, type, requestId, iso(now), +result.ok, result.code, body);
      return result;
    });
  }

  reserve(request, recovery = null) {
    if (this.#mode !== 'synthetic') return refuse('OBSERVATION_ONLY');
    return this.#register(request, recovery);
  }

  registerOriginal(request, recovery = null) {
    if (this.#mode !== 'provider') return refuse('PROVIDER_ONLY');
    return this.#register(request, recovery);
  }

  #register(input, record) {
    let request, recovery;
    try {
      request = normalize(input, ['asset', 'payer', 'recipient']);
      validateBinding(request);
      resource(request.resourceId);
      if (![request.requestId, request.intentId, request.chain].every(validId))
        return refuse('INVALID_SCHEMA');
      recovery = validateRecovery(record);
    } catch {
      return refuse('INVALID_SCHEMA');
    }
    const { requestId, intentId } = request;
    const synthetic = this.#mode === 'synthetic';
    return this.#record(
      synthetic ? 'reserve' : 'register',
      requestId,
      { request, recovery },
      (now, old) => {
        if (old) {
          if (
            canonical(request) !== canonical(old.request) ||
            canonical(recovery) !== canonical(old.recovery)
          )
            return refuse('REQUEST_ID_CONFLICT');
          return old.refusalReason ? refuse(old.refusalReason) : accept('ORIGINAL_REQUEST_REPLAY');
        }
        if (this.#db.prepare('SELECT 1 FROM purchases WHERE intentId=?').get(intentId))
          return refuse('INTENT_ALREADY_EXISTS');
        const p = this.#policy;
        const matches =
          request.chain === p.allowedChain &&
          request.asset === p.allowedAsset &&
          request.payer === p.allowedPayer &&
          request.recipient === p.allowedRecipient &&
          request.resourceId === p.allowedResource;
        // Provider registration tracks an existing liability. It grants no
        // authority, including when the policy expired or budget was exceeded.
        if (!synthetic && !matches) return refuse('POLICY_MISMATCH');
        let refusal = null;
        if (synthetic) {
          if (!matches || BigInt(request.amount) > BigInt(p.perPaymentLimit)) refusal = 'POLICY_REFUSED';
          else if (now >= Date.parse(p.expiresAt)) refusal = 'POLICY_EXPIRED';
          else if (BigInt(request.amount) > BigInt(this.#budget(now).remaining))
            refusal = 'BUDGET_EXCEEDED';
        }
        const status = refusal ? 'not-submitted' : synthetic ? 'reserved' : 'uncertain';
        this.#db
          .prepare(
            `INSERT INTO purchases
        (requestId,intentId,request,recovery,amount,createdMs,status,refusal) VALUES(?,?,?,?,?,?,?,?)`,
          )
          .run(
            requestId,
            intentId,
            canonical(request),
            canonical(recovery),
            request.amount,
            now,
            status,
            refusal,
          );
        return refusal
          ? refuse(refusal)
          : accept(synthetic ? 'AUTHORIZED_AND_RESERVED' : 'ORIGINAL_REGISTERED');
      },
    );
  }

  // This is an at-most-once synthetic handoff, never a provider operation.
  claim(requestId) {
    if (this.#mode !== 'synthetic') return refuse('OBSERVATION_ONLY');
    if (!validId(requestId)) return refuse('INVALID_SCHEMA');
    return this.#record('claim', requestId, null, (now, purchase) => {
      if (!purchase) return refuse('UNKNOWN_REQUEST');
      if (purchase.refusalReason) return refuse('NOT_AUTHORIZED');
      if (purchase.claimedAt) return refuse('CLAIM_ALREADY_USED');
      if (now >= Date.parse(this.#policy.expiresAt)) return refuse('POLICY_EXPIRED');
      this.#db
        .prepare("UPDATE purchases SET status='uncertain', claimedMs=? WHERE requestId=?")
        .run(now, requestId);
      return accept('CLAIMED');
    });
  }

  #settle(now, purchase, transactionId, code) {
    const tx = txKey(transactionId);
    if (purchase.transactionId)
      return purchase.transactionId === tx
        ? accept('SETTLEMENT_ALREADY_RECORDED')
        : refuse('CONFLICTING_SETTLEMENT');
    if (
      this.#db
        .prepare('SELECT 1 FROM purchases WHERE transferRef=? AND requestId<>?')
        .get(tx, purchase.request.requestId)
    )
      return refuse('TRANSACTION_REUSED');
    const status = this.#mode === 'synthetic' ? 'confirmed' : 'observed';
    this.#db
      .prepare('UPDATE purchases SET transferRef=?,settledMs=?,status=? WHERE requestId=?')
      .run(tx, now, status, purchase.request.requestId);
    return accept(code);
  }

  notify(input) {
    if (this.#mode !== 'synthetic') return refuse('OBSERVATION_ONLY');
    let e;
    try {
      e = notification(input);
    } catch {
      return refuse('INVALID_SCHEMA');
    }
    return this.#record(
      'notification',
      e.requestId,
      e,
      (now, purchase) => {
        if (!purchase) return refuse('UNKNOWN_REQUEST');
        if (!purchase.claimedAt) return refuse('NOT_CLAIMED');
        if (e.type === 'payment.timed_out')
          return accept(purchase.transactionId ? 'ALREADY_CONFIRMED' : 'SETTLEMENT_UNCERTAIN');

        // Reuse the engine's exact synthetic transfer checks against the original
        // approved binding. Durable ordering and cross-request uniqueness live here.
        const { request, createdAt: at, policy } = purchase;
        const initial = createSession({ policy, startedAt: at });
        const grant = applyEvent(initial, {
          id: 'grant',
          type: 'purchase.requested',
          at,
          request,
          policyId: policy.id,
        });
        const { result } = applyEvent(grant.state, { ...e, id: 'receipt', at: iso(now) });
        if (!result.ok) return refuse(result.code);
        return this.#settle(now, purchase, e.evidence.transactionId, result.code);
      },
      e.id,
    );
  }

  async observe(requestId) {
    if (this.#mode !== 'provider') return refuse('PROVIDER_ONLY');
    const purchase = this.get(requestId);
    if (!purchase) return refuse('UNKNOWN_REQUEST');
    const { request, policy } = purchase;
    // No database lock during network I/O, no SDK client supplied by a caller
    // of observe(), and no interface for submitting an external "verified" flag.
    const { observeOriginal, isOriginalObservation } = await import('./coinbase.mjs');
    const result = await observeOriginal({
      client: this.#client,
      rpcUrl: this.#rpcUrl,
      request,
      policy,
      mode: 'approval',
    });
    if (
      !isOriginalObservation(result) ||
      result.requestId !== requestId ||
      result.intentId !== request.intentId ||
      result.policyId !== policy.id
    )
      return refuse('UNBOUND_OBSERVATION');
    return this.#record('provider', requestId, result, (now, current) => {
      // A reference can precede confirmation. Keep the first provider reference
      // pinned even if the receipt is unavailable. A change needs human review.
      const tx = result.transactionId;
      if (!tx) return refuse(result.status === 'observed' ? 'INVALID_TRANSACTION' : result.code);
      if (!/^0x[0-9a-f]{64}$/.test(tx)) return refuse('INVALID_TRANSACTION');
      if (current.transferRef && current.transferRef !== tx) return refuse('CONFLICTING_SETTLEMENT');
      if (result.status === 'observed') return this.#settle(now, current, tx, result.code);
      if (!current.transferRef) {
        const assignment = this.#db.prepare(
          'UPDATE OR IGNORE purchases SET transferRef=? WHERE requestId=?',
        );
        if (!assignment.run(tx, requestId).changes) return refuse('TRANSACTION_REUSED');
      }
      return refuse(result.code);
    });
  }

  recordDelivery(requestId, observation) {
    const purchase = this.get(requestId);
    if (!purchase) return refuse('UNKNOWN_REQUEST');
    if (!isRecoveryObservation(observation, purchase) || observation.requestId !== requestId)
      return refuse('UNBOUND_OBSERVATION');
    return this.#record(
      'delivery',
      requestId,
      observation,
      (now, current) => {
        const { code, delivery } = observation;
        if (code !== 'RECOVERED') return refuse(code);
        if (
          !current.transactionId ||
          !current.recovery ||
          !isRecoveryObservation(observation, current) ||
          !delivery ||
          !['requestId', 'intentId', 'resourceId'].every((k) => delivery[k] === current.request[k])
        )
          return refuse('RECOVERY_MISMATCH');
        if (now >= Date.parse(current.recovery.expiresAt)) return refuse('RECOVERY_EXPIRED');
        if (current.delivery)
          return canonical(current.delivery) === canonical(delivery)
            ? accept(code)
            : refuse('CONFLICTING_DELIVERY');
        this.#db
          .prepare('UPDATE purchases SET delivery=? WHERE requestId=?')
          .run(canonical(delivery), requestId);
        return accept(code);
      },
      observation.id,
    );
  }

  #purchase(row) {
    const { status, transferRef, refusal, createdMs, settledMs, claimedMs } = row;
    return freeze({
      mode: this.#mode,
      policy: this.#policy,
      request: JSON.parse(row.request),
      recovery: JSON.parse(row.recovery),
      authorizationStatus:
        this.#mode === 'provider' ? 'external-unverified' : refusal ? 'refused' : 'approved',
      refusalReason: refusal,
      paymentStatus: status,
      transferRef,
      transactionId: settledMs === null ? null : transferRef,
      createdAt: iso(createdMs),
      claimedAt: iso(claimedMs),
      settledAt: iso(settledMs),
      deliveryStatus: row.delivery ? 'received' : 'not-received',
      delivery: JSON.parse(row.delivery),
    });
  }

  get(requestId) {
    if (!validId(requestId)) return null;
    const row = this.#db.prepare('SELECT * FROM purchases WHERE requestId=?').get(requestId);
    return row ? this.#purchase(row) : null;
  }

  exportEvidence() {
    return this.#transaction(
      (now) => ({
        format: 'paylatch-coordinator-v1',
        mode: this.#mode,
        exportedAt: iso(now),
        notice:
          this.#mode === 'synthetic'
            ? 'Synthetic ledger only. No funds moved.'
            : 'Operator-supplied originals and provider observations. No independent proof of authorization or consensus.',
        policy: this.#policy,
        expired: now >= Date.parse(this.#policy.expiresAt),
        budget: this.#budget(now),
        purchases: this.#db
          .prepare('SELECT * FROM purchases ORDER BY rowid')
          .all()
          .map((row) => this.#purchase(row)),
        events: this.#db
          .prepare('SELECT * FROM events ORDER BY seq')
          .all()
          .map(({ data, ok, ...row }) => ({ ...row, ok: Boolean(ok), data: JSON.parse(data) })),
      }),
      false,
    );
  }
}
