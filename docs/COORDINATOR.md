# A durable purchase record

The Node coordinator serializes workers sharing **one SQLite file on one local host**. It reserves an exact amount before a worker can claim a simulated instruction. It cannot send a payment. A separate observation mode reads an operator-registered Wallet MCP request. Each file pins its mode and one policy version, including the full policy contents.

Run with Node 22.13 or later. Some Node releases print an experimental warning for the built-in SQLite module.

```sh
node --test tests/coordinator.test.mjs
node scripts/recover-purchase.mjs
```

The second command uses a temporary ledger and a loopback seller. Compare `before` with `evidence.purchases[0]`. The request, transfer and charged amount stay fixed. Only the delivery record changes. The seller receives two read-only GETs, one for job status and one for the result. The trace omits the returned content.

## Reproduce a late settlement

Run in the repository root. The host clock here is the synthetic scenario clock. Reopen the same file to inspect the ledger or exercise the retry guards.

```sh
node --input-type=module <<'JS'
import {Coordinator} from './lib/coordinator.mjs';
import {DEMO_POLICY, STARTED_AT, newScenario, advanceScenario} from './dist/scenarios.mjs';

const initial = newScenario('missing-content');
const request = initial.requests[0].binding;
const receipt = advanceScenario(initial).state.journal.at(-1).event;
const {requestId} = request;
let now = Date.parse(STARTED_AT);
const db = new Coordinator({
  path: 'demo.sqlite', mode: 'synthetic', policy: DEMO_POLICY, clock: () => now
});
try {
  now = Date.parse(db.get(requestId)?.settledAt ?? STARTED_AT);
  db.reserve(request);
  if (db.claim(requestId).ok) {
    db.notify({id:'lost', type:'payment.timed_out', requestId, at:STARTED_AT});
  }
  db.reserve({...request, requestId:'replacement'});
  now = Date.parse(receipt.at);
  db.notify(receipt);
  console.log(JSON.stringify(db.exportEvidence(), null, 2));
} finally {
  db.close();
}
JS
```

A fresh run has one successful claim, a refused replacement, 10,000,000 base units of gross spend and no delivery. For a later read-only snapshot, open the same file with its pinned policy and mode, use a clock at or after the last recorded observation, call `exportEvidence()`, then close it. The snapshot includes the original requests, policy, event outcomes, source observations, coordinator times and aggregate budget. It is an unsigned operator report. The browser bundle verifier accepts only its own synthetic format.

## What is persisted

| Operation | Durable effect |
| --- | --- |
| `reserve(request, recovery?)` | Synthetic only. Bind one intent and request to one exact purchase and optional seller job. Check chain, asset, payer, recipient, resource, amount, expiry and shared budget. An exact replay creates no new reservation. A policy refusal also retains the original identity. |
| `claim(requestId)` | Synthetic only. Check expiry again. Atomically record the first handoff and move the hold to uncertain **before** returning success. A worker that dies immediately after commit cannot claim again. |
| `notify(event)` | Synthetic only. Accept only timeout and payment receipt events for a claimed request. Recheck the engine’s exact transfer rules. A stale timeout cannot undo a recorded settlement. |
| `registerOriginal(request, recovery?)` | Provider mode only. Record existing exposure supplied by a trusted operator. This action neither authorizes nor claims a purchase. An old or overspent policy cannot erase an outstanding obligation. |
| `await observe(requestId)` | Provider mode only. Read the original request using the host's configured Wallet MCP client and RPC endpoint. Persist the adapter's specific outcome. A first hash reference can precede settlement. Only the supported matching observation can set payment status to `observed`. See [the adapter](COINBASE.md). |
| `recoverDelivery(db, requestId, options)` | The separate seller adapter checks the original request and job. The database accepts only its bound observation, rechecks expiry before recording delivery, and refuses a changed result. Recovery has no dispatch path. |

The operator supplies only public, non-secret IDs, labels, expectations and explicit non-capability job URLs. IDs are case-sensitive ASCII letters, numbers, underscores, colons, dots and dashes, up to 256 characters. EVM address and hex transfer identities normalize to lowercase. A resource can also be a canonical public HTTPS URL without credentials, query or fragment. The request purpose is an operator-authored public description. Never place personal information, credentials, signed requests or seller content in it.

## Failure behavior

- **Concurrent purchases.** Every mutation uses `BEGIN IMMEDIATE` and commits its outcome and state change together. The next writer recomputes exposure under the lock. Amounts are decimal strings summed with `BigInt`. A lock timeout, database error or regressed host clock fails the operation. Inspect the original record before acting again.
- **Uncertain handoff.** A claim can be lost between commit and dispatch. The ledger deliberately favors a stranded reservation over repeating an instruction. There is no automatic resend, replacement, lease expiry or release. This is at-most-once local admission. It cannot guarantee delivery or exactly-once provider execution.
- **Budget.** Pending and uncertain amounts remain held indefinitely. Gross settled amounts count for 24 hours after the coordinator first records settlement. Repeated callbacks cannot move that timestamp. Source timestamps are evidence, never budget clocks. The browser reducer models refunds separately. The coordinator has no refund or budget-credit operation.
- **Reordering and conflicts.** Event IDs bind canonical inputs including the original timestamp. A duplicate leaves state unchanged. Conflicting uses of an admitted ID, including a refused receipt's ID, are logged and rejected. Each transfer reference is unique across purchases. A different reference for the same purchase needs manual review. A late failure or a changed receipt cannot erase a prior observation. Malformed inputs are rejected before journaling.
- **Trust and scope.** The host controls the database, clock, policy, SDK connection and merchant origin. Use a private directory outside `dist/`. Do not let untrusted callers choose the file, client, clock or policy. Separate files, copied databases, other wallets and external signing routes do not share this budget. Policy rollover, multi-host coordination, reorg resolution, automatic release of proven unspent funds and a real financial outbox remain outside this demonstration.

The tests synchronize five child processes against two available reservations, race three claims, then exercise a separate worker killed by `SIGKILL` immediately after its claim commits. Additional checks cover old and conflicting callbacks, first-reference pinning, exact rolling-window boundaries, provider outages and seller record expiry during a commit.
