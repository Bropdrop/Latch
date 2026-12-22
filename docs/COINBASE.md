# Inspect an existing Wallet MCP request

This adapter answers one question. Does the transaction reported for the original request contain the expected USDC transfer at the required depth on Base Sepolia?

A positive result is an **observation**. The operator supplies the association between the human intent, policy, original request and purchase terms. PayLatch checks the provider response and transfer against those expectations. It cannot establish who approved the purchase or whether the seller delivered anything.

## Demonstrated on 22 December 2026

- `node --test tests/coinbase.test.mjs tests/receipt-verifier.test.mjs` runs with synthetic responses and a loopback HTTP server. It exercises a real SQLite coordinator, the SDK call contract, the JSON-RPC collector and exact receipt checks.
- `node scripts/verify-base-receipt.mjs --probe` reads the public chain ID and latest L2 block. The [recorded result](../verification/network.json) is a single provider's response. No wallet, transaction or confirmations were checked.
- The [optional SDK check](../verification/wallet-sdk.txt) used the official TypeScript MCP SDK 1.32.3 with a local in-memory server. The server observed exactly one original-request status lookup. A `signed` response stayed pending.

There was no authenticated Wallet MCP connection or authorized transaction reference for this review. The response profile, account capabilities and real transaction path still need a Coinbase testnet session. No payment was initiated or completed.

## Reproduce the SDK check

In a disposable copy of this repository, run these commands with Node.js 22.13+ and npm. The runtime accepts a host-provided client. Only this optional contract check needs the SDK installed locally.

```sh
npm install --ignore-scripts --no-save --package-lock=false @modelcontextprotocol/sdk@1.32.3
node scripts/check-wallet-sdk.mjs
```

The check uses the SDK's `Client`, `Server` and `InMemoryTransport`. The mock response tests interoperability with the protocol. It cannot establish Coinbase's current session-specific output schema.

## Use in an authenticated operator process

1. Use the existing user's approved OAuth connection to [Wallet MCP](https://wallet-mcp.coinbase.com). The host must establish the server identity and check its advertised tools, selected account, approval mode and Base Sepolia x402 support. Keep login, client and transport configuration outside the browser, ledger and review archive. Stop if any capability is missing.
2. Load the original **exact** purchase binding and immutable policy from the operator's trusted records. Use the Wallet MCP `requestId` as `request.requestId`. The local intent ID is separate. A merchant job ID, x402 payment-identifier and transaction hash are different identifiers.
3. Configure one provider ledger with the original policy. Provide the authenticated SDK client and a trusted HTTPS Base Sepolia RPC. An agent must never choose the endpoint or inject a client. Omission of `rpcUrl` uses the public Base Sepolia endpoint and sends the transaction hash to that provider when eligible. Use a trusted private endpoint when required.

```js
import { Coordinator } from './lib/coordinator.mjs';

// Variables come from the trusted host. The original purchase already exists.
const ledger = new Coordinator({
  mode: 'provider', path: ledgerPath, client, rpcUrl, policy,
});
try {
  const registration = ledger.registerOriginal(request);
  if (!registration.ok) throw new Error(registration.code);
  const decision = await ledger.observe(request.requestId);
  const purchase = ledger.get(request.requestId);
  const evidence = ledger.exportEvidence();
  // Show decision.code, purchase.paymentStatus and purchase.deliveryStatus
  // separately. Restrict access to the export and review it before sharing.
} finally {
  ledger.close();
}
```

Use an opaque public resource ID and a non-sensitive purpose. The request uses the following fields.

| Field | Meaning |
| --- | --- |
| `intentId`, `requestId` | Stable human intent and already issued provider request |
| `chain`, `asset` | `eip155:84532` and `0x036cbd53842c5426634e7929541ec2318f3dcf7e` |
| `payer`, `recipient` | Distinct nonzero EVM addresses in the USDC Transfer event |
| `amount` | Positive decimal base units as text, six decimals for USDC |
| `resourceId`, `purpose` | Resource binding and human description |

The policy uses `id` for its version and fixes `allowedChain`, `allowedAsset`, `allowedPayer`, `allowedRecipient`, `allowedResource`, `perPaymentLimit`, `budgetLimit`, `expiresAt`, `minimumConfirmations` and `rollingWindowMs`. Observing an existing request can continue after expiry. The adapter refuses unsupported bindings, including individual amounts above the original ceilings.

## How to read the evidence

The only Wallet MCP tool call is `get_request_status({requestId})`. The SDK associates the reply with that specific call. The adapter reads the top-level object in `structuredContent` or one bounded JSON text block when structured content is absent. It checks any echoed request ID and records whether it was present. It accepts only the narrow documented status and transaction reference combination below. Missing fields, unexpected schemas and unsupported execution modes never lead to payment confirmation.

| Observation | Effect |
| --- | --- |
| Wallet unavailable, tool error or unknown status | Pending with a reason. No second purchase. |
| `accepted`, `signed`, `pending`, `expired`, incomplete or unresolved | Preserve the hold and any syntactically valid transaction reference. |
| Failed, reverted, rejected or conflicting evidence | Refuse the observation. The adapter cannot release funds or certify nonpayment. |
| `completed` without `txHash` | Pending with `TRANSACTION_REFERENCE_MISSING`. |
| `completed` with `txHash` | Check [transaction, receipt, block, token event and depth](LIVE_RECEIPT.md). Only matching observations can move payment to `observed`. |
| Later observations disagree | Keep the journal and prior observation for manual reconciliation. Delivery remains separate. |

The coordinator pins the first reported transaction hash in `transferRef`, including during uncertainty. A different hash or reuse by a different request requires manual review. The purchase's `transactionId` stays empty until the transfer observation passes the checks.

The observation includes the binding, provider status and time when available, transaction reference, RPC source class, receipt decision, observed block and depth when available, and completion time. Only the default public endpoint is named. The host must separately retain the identity of any custom provider. Loopback HTTP is for local tests. Raw responses, URLs with credentials and provider diagnostics are excluded.

The process accepts adapter output through the coordinator's own call. A JSON copy loses its in-memory identity. This protects against accidental replay of exported files. All software in the operator process, its clock, the authenticated SDK connection, the database and RPC source must be trusted. A forged client or compromised host can fabricate observations.

## Questions for a testnet review

- Which approval-based x402 exact requests expose `completed` and `txHash` through `get_request_status`? Can the original ID and policy binding also be attested?
- Can a caller retrieve a persisted response with a read-only operation that cannot submit a first payment? PayLatch does not invoke `complete_x402_request` because first completion can pay.
- Which provider status and block-depth criteria should govern reorganization handling and release of uncertain holds?

See [primary sources and mode distinctions](SOURCE_NOTES.md).
