# Codex handoff: PayLatch

## Mission

Continue this working reference prototype into a defensible Coinbase integration demonstration that David Boyd can present to the Coinbase Developer Platform / Wallet MCP / x402 engineering teams.

Start by running the existing project. Preserve the explicit distinction between simulated demonstrations, provider-observed transaction data, and independently verified facts. The objective is reliable payment completion and recovery with reviewable authorization evidence.

## Current source and commands

- Node.js 20+; no application dependencies are required for the current implementation.
- Run the complete tests: `node --test tests/*.test.mjs`.
- Serve the UI: `python3 -m http.server 8080 --directory dist`.
- Receipt-verifier help: `node scripts/verify-base-receipt.mjs --help`.
- Read `README.md`, `docs/ENGINE.md`, `docs/LIVE_RECEIPT.md`, and `docs/SOURCE_NOTES.md` before editing.
- The interactive lab's transactions are synthetic. A bundle that replays correctly is not evidence of a real payment.
- Hosting metadata may be absent from the portable review pack. Do not recreate or overwrite a Site identity; use the user's requested deployment target.

## Phase 1: review and tighten the implemented model

Review the reducer, retry decision, event de-duplication, exact transfer binding, refund accounting, budget accounting and bounded bundle import. Validate the tests against independent examples. Add a test only when it resolves a concrete untested requirement or an observed defect.

Acceptance: a delayed or lost HTTP response cannot authorize a second purchase for the same unresolved intent; repeated callbacks cannot increase charges; conflicting events cannot silently rewrite history; refunded value does not automatically expand the original spending budget; delivery can remain missing after payment confirmation.

The current state engine runs within one process. It is not yet an authoritative multi-process payment coordinator. Retain that limitation until the next phase is implemented and tested.

## Phase 2: durable coordinator

Add a small persistence adapter with atomic transactions and uniqueness constraints for human intent, provider request, event identity, and transfer evidence. Reserve a shared budget before requesting financial execution. Separate the original payment authorization from an observation or content-recovery retry.

Keep uncertain operations reserved across process crashes and restarts. A timeout is an observation about communication, not proof of nonpayment. Recovery must inspect the original identifiers before considering a replacement. Explicitly model policy expiry, pending reservations, rolling-window usage, and concurrent purchases.

Acceptance: concurrent workers cannot oversubscribe one budget; crash recovery cannot issue a second financial instruction for the same purchase; out-of-order or duplicate notifications produce deterministic results; evidence can be exported without relying on the operator dashboard.

## Phase 3: Coinbase adapter with read-only integration first

Refresh the official Wallet MCP and x402 documentation before choosing APIs. Execution modes and account capabilities differ. Use supported interfaces and established libraries. Implement a narrow adapter for original-request status and transaction references. Keep amount, chain, asset contract, recipient, payer, intent ID, provider request ID, policy version, timestamps, and relevant evidence provenance explicit.

Start on a supported testnet and with read-only observations. Use the included EVM verifier against a known, authorized transaction and record the observation source, block, confirmation policy, observation time, and limitations. Never label a single RPC query independent consensus verification.

Acceptance: real provider observations flow into the model without substituting synthetic fixture flags for authenticated evidence. Wrong chain, contract, sender, recipient, amount, status, block association, or insufficient confirmation evidence cannot produce a settled decision. Unavailable evidence produces a pending or refused outcome with a specific reason.

## Phase 4: original-purchase delivery recovery

Implement only the recovery mechanisms supported by the selected payment mode and seller. Preserve request identifiers and merchant-provided result/job/status links. Distinguish re-fetching an already purchased result from authorizing a new charge. Handle expired recovery records explicitly; expiry does not establish nonpayment.

Acceptance: an engineer can demonstrate a confirmed payment with a lost content response, recover through the supported original-request flow, and show the resulting payment/delivery records without assuming every seller or mode supports replay.

## Phase 5: enforceable delegated authorization

Integrate an established wallet signer or smart-account mechanism. Only authority actually governed by that mechanism can be enforced. Model additional signing routes, existing spending allowances, and other accounts explicitly. The agent must not be able to enlarge its own permissions.

Acceptance: reviewable, human-approved limits bind specific chains, assets, destinations, amounts, operations and expiry. Unsupported or unbounded actions are refused. Stopping future authorization is never presented as reversing past payments.

## Phase 6: review package

Update the engineering brief and source notes with exact demonstrated behavior. Include reproducible commands, the source revision, test output, trace files stripped of secrets, screenshots of actual scenarios, and a short operator walkthrough. Keep evidence portable and independently inspectable. Any file checksum establishes integrity only; authenticated claims require a supported trust and signature model.

The proposed reviewer request is for feedback on integration semantics and a small testnet collaboration. It is not a bug-bounty submission unless separate work establishes an actual in-scope defect with reproducible evidence.

## Authority and secrets

Current authorization covers implementation, local tests, synthetic demonstrations, documentation, and read-only verification. Obtain explicit authorization before signing transactions, spending funds, changing an account's permissions, making the Site public, or sending external messages. Do not use private keys, seed phrases, API credentials, or signed spending payloads in the UI, test fixtures, source, logs, or review pack.

## Stop conditions

Preserve uncertainty when a provider or chain cannot be observed. Do not replace a blocked provider with a different wallet identity or silently weaken the transaction checks. If a required capability is unavailable, state the blocked integration and complete the remaining local work. Report measured results and remaining gaps directly.
