# Payment outcome engine

Demonstrator date: **22 December 2026**.

The dependency-free browser ES module models the distinction between payment authorization, uncertain settlement, observed settlement, result delivery and refunds. All addresses, transaction identifiers, token identifiers, receipts and purchased responses are **wholly synthetic**. The chain label `eip155:84532` names Base Sepolia for context; it does not mean a transaction was sent there. The token is deliberately named `demo:usdc`.

No engine or scenario action connects a wallet, asks for keys, signs a payload, broadcasts a transaction, queries a provider or moves money. The fixtures illustrate documented integration edge cases. They are not claims of defects in Coinbase or any other provider.

## Run

Use Node 22.13 or newer for the full suite. No package installation is required.

```sh
node --test tests/engine.test.mjs
npm test
python3 -m http.server 3000 --directory dist
```

The first command runs the browser engine tests. `npm test` also discovers the other test modules included in the complete package. The static interface loads ES modules and should be opened through the local HTTP server instead of `file://`.

## UI API

Import from `dist/scenarios.mjs`:

| Export | Contract |
| --- | --- |
| `SCENARIOS` | Frozen array of `{id, title, summary, tags}`. |
| `newScenario(id)` | Returns immutable state after the scenario's first authorization attempt. |
| `advanceScenario(state)` | Returns `{state, result: {ok, code, message}}` after one fixture event. |
| `attemptRetry(state)` | Attempts a **new purchase request for the existing intent**. This deliberately demonstrates a refusal, not a safe automatic resend. Returns the same wrapper. |
| `getView(state)` | Returns the normalized UI projection described below. |
| `exportBundle(state)` | Returns a JSON-safe synthetic evidence bundle. |
| `verifyBundle(bundle)` | Returns `{ok, errors, state?, view?}` after bounded deterministic replay and known-scenario validation. |

The view includes independent `authorizationStatus`, `paymentStatus`, `deliveryStatus` and `refundStatus` values, the exact `request` and `policy`, a `budget`, a `timeline`, explanatory `checks`, `resultMessage`, `scenarioId`, `stepIndex`, `stepCount`, `canAdvance` and `nextStepLabel`.

`state` is a plain, deeply frozen JSON-safe object. Mutations return a replacement state. Consumers must replace their state with the returned `.state`; they must not edit fields directly. Engine callers must use state from `createSession`, the scenario wrappers, or successful replay verification. Directly supplying an invented state object is outside the API contract.

The lower-level exports in `dist/engine.mjs` include `createSession`, `applyEvent`, `budgetAt`, `getView`, `exportBundle` and `verifyBundle`. The lower-level bundle verifier supports arbitrary *synthetic* event journals. The scenario verifier additionally requires the selected known fixture, its exact initial policy, permitted event sequence and correctly reconstructed scenario position.

## State and budget rules

- The exact request binds intent ID, request ID, policy ID, chain, token identifier, payer, recipient, amount and resource. A repeated request ID with changed payment details is refused.
- Amounts are canonical positive decimal **token base-unit strings**. Internal arithmetic uses `BigInt`; no floating-point amounts or JSON BigInts are accepted. Supported amounts are at most `2^128 - 1`. The display token uses six decimals.
- An approved purchase reserves its full amount immediately. Pending and uncertain reservations both consume the shared budget. A timeout does not release them.
- A new purchase for an existing intent is refused. Recovering the original request records an observation request; it does not issue a new authorization or transfer.
- Synthetic settlement evidence must match the exact request, report success and meet the configured fixture confirmation count. Missing, incomplete, unsuccessful or mismatched evidence cannot release the reserve or confirm payment.
- Confirmation changes reserved funds into **gross confirmed spend**. A later timeout cannot undo that evidence.
- Delivery is an independent status. A matching result can arrive before settlement, and a confirmed payment can remain undelivered. Receipt of content does not establish its quality, truth or contractual acceptability.
- A requested refund is not returned money. A confirmed refund requires the original payment linkage, exact requested refund amount, reversed payer/recipient, matching token/chain and sufficient fixture confirmations. Aggregate requested refunds cannot exceed the purchase amount.
- Refunds are shown separately and do not restore the rolling spending budget. Gross confirmed spend ages out exactly 24 hours after its **observation/confirmation time in the simulation**. Uncertain reservations remain held regardless of age. This is a deliberately conservative exposure model, not an accounting ledger or a claim about provider billing semantics.
- The demonstrator never authorizes a replacement request for the same intent, even after refusal, completion or refund. A production revision/reapproval lifecycle would need an explicit design.

## Deduplication and replay

Every admitted event ID is bound to its canonical JSON contents, including timestamps. An exact repeated callback leaves financial and delivery state unchanged. Reusing the ID with different contents is refused, including when the first observation was rejected. Corrected evidence therefore needs a new observation ID.

Independent matching observations of an already recorded transaction are idempotent. One transaction ID cannot be allocated to two requests or refunds. Distinct conflicting settlement or refund transactions require reconciliation; the reducer does not select one silently.

Each JSON-safe attempt is journaled with its accepted/refused outcome. Invalid non-JSON input is rejected before journal admission. Failed transitions discard their partial draft state. New observations cannot move the simulation clock backwards; identical callback replay can refer to its original earlier timestamp.

An export contains the initial policy, ordered input attempts, expected outcome and scenario position. Import reconstructs the engine from its initial state and compares the result. Rejected evidence can legitimately appear in a valid bundle because the bundle records that it was refused.

Import rejects unsupported schema versions, non-synthetic declarations, unexpected fields, unsafe object keys, non-JSON values, excessive nesting, overlong strings, more than 500 event attempts and bundles over two million canonical characters. Event inputs are separately limited to 30,000 characters.

**A successful replay establishes internal consistency only.** The bundle has no trusted signature, provider attestation or independent origin. A person can author a different self-consistent synthetic ledger. This engine does not turn such a file into authentic proof of payment. No cryptographic construction is implemented here.

## Changes in version 0.2

An EVM transaction reference is allocated under a lowercase hex identity while the original callback remains in the journal. The receipt and refund paths use the same comparison. Browser formatting keeps token units exact through display.

The importer checks the synthetic notice, requires dense arrays and charges canonical input size during traversal. Events must fit the envelope nesting limit. A rejected input cannot poison later observation or break timeline projection. The scenario verifier disallows probes before the first authorization. Retry probes cannot consume slots required to finish the original scenario. Browser imports additionally cap the UTF-8 input at 2,000,000 bytes.

**Recover a lost result** illustrates a participating seller. **Paid, but no response** deliberately ends with no delivery. The browser is entirely in memory. Its synthetic receipts never feed a provider ledger.

## Separate evidence paths

- [The SQLite coordinator](COORDINATOR.md) serializes one host's admissions. Only its synthetic mode supports a simulated claim. It cannot issue a financial instruction.
- [The Wallet MCP adapter](COINBASE.md) queries status for an already registered approval-mode request. Matching transaction observations are called observed. No authenticated wallet session was exercised.
- [The seller demo](RECOVERY.md) reopens the ledger and fetches the result of one original job over loopback.
- [The Safe experiment](AUTHORITY.md) tests a single delegated route in an isolated EVM. It cannot constrain an external wallet.

The model covers exact fixed-price purchases. Batch transfers, escrow, fees, partial capture, reorg adjudication, signer authentication and production dispute handling remain open. No security audit, production readiness or ability to reverse a payment is claimed.
