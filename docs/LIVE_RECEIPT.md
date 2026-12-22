# Read-only transfer receipt verification

The CLI checks an explicitly expected ERC-20 transfer against JSON-RPC observations. The browser lab remains synthetic. The separate [Wallet MCP adapter](COINBASE.md) uses the same consistency checks, with the chain and token pinned for Base Sepolia USDC.

The adapter does not hold keys, request a wallet connection, sign messages, send transactions, approve token spending, or move money. It needs a public transaction hash and public payment expectations. The standalone verifier runs on Node.js 20+. Use Node.js 22.13+ for the complete project.

## Check public network availability

```sh
node scripts/verify-base-receipt.mjs --probe
```

This calls `eth_chainId` and reads the latest block from the public Base Sepolia endpoint. It prints only the source, chain, observation time, block number, block hash, methods and scope. The [recorded probe](../verification/network.json) used Node 24 with `--use-env-proxy` to respect the environment's configured network proxy. It establishes no payment or confirmation depth. No authorized payment reference was provided for this review.

## Meaning of a successful result

`status: "verified"` means that the supplied observations consistently show **one exact expected-token Transfer event** at the required observed block depth. It does not establish that a customer authorized a purchase, that a service was delivered, that an invoice is owed, or who controls an address.

The RPC provider is a trust dependency. This adapter checks response consistency and calls the provider for the block currently associated with the receipt's height. It does not operate a consensus node or independently validate cryptographic receipt inclusion. A fixture replay checks only the supplied file.

## Check a real Base Sepolia transaction

For an authorized read, substitute the actual public details of the original payment. The RPC provider will receive the transaction hash.

```bash
node scripts/verify-base-receipt.mjs \
  --rpc https://sepolia.base.org \
  --tx 0xYOUR_64_HEX_CHARACTER_TRANSACTION_HASH \
  --chain-id 84532 \
  --token 0x036CbD53842c5426634e7929541eC2318f3dCF7e \
  --from 0xYOUR_40_HEX_CHARACTER_TOKEN_SENDER \
  --to 0xYOUR_40_HEX_CHARACTER_RECIPIENT \
  --amount-base-units 1000000 \
  --min-confirmations 2
```

You can set `RPC_URL` instead of passing `--rpc`. Do not supply a private key or seed phrase. If a provider requires a credential in its URL, use `RPC_URL` and protect that environment setting. The transfer CLI excludes provider URLs and transport exceptions from output. Record a safe provider label alongside each result. A public endpoint may rate-limit requests.

Base's documentation identifies Base Sepolia with chain ID **84532** and the public endpoint above. Circle's documentation identifies its Base Sepolia USDC token as **0x036CbD53842c5426634e7929541eC2318f3dCF7e**. USDC uses six decimal places, so `1000000` base units represents one testnet USDC in this example. The adapter itself never infers decimals or the identity of a token from its name or ticker.

Testnet assets have no asserted monetary value. The demonstration uses two observed Base Sepolia blocks. A production finality policy needs a separate decision.

## Explicit payment expectation

A transfer check uses the following expectations.

| CLI flag | Exported API field | Meaning |
| --- | --- | --- |
| `--chain-id` | `expected.chainId` | Exact intended chain ID. |
| `--tx` | `expected.txHash` | Exact transaction hash to inspect. |
| `--token` | `expected.token` | Approved token contract address. |
| `--from` | `expected.from` | Sender in the token's Transfer event. |
| `--to` | `expected.to` | Recipient in that event. |
| `--amount-base-units` | `expected.amountBaseUnits` | Positive decimal integer string in the token's smallest units. |
| `--min-confirmations` | `expected.minConfirmations` | Required observed block depth. Minimum one, default two. |

The token sender may differ from the transaction submitter, as happens with permitted `transferFrom` operations and relayers. The adapter checks that the receipt and transaction agree about the submitter and target, and separately binds the token event's sender and recipient. It does not infer the submitter's human identity or authorization from either address.

The expected token is caller-supplied deliberately. An arbitrary contract can emit misleading events. Approve the asset's canonical contract before accepting it as payment; the verifier does not promote any caller-supplied token into USDC merely because its event format matches ERC-20.

## Outcomes and exit codes

| Status | Exit code | Interpretation |
| --- | --- | --- |
| `verified` | `0` | The observations satisfy the explicit transfer and block-depth policy. |
| `pending` | `2` | Evidence is unavailable or unresolved, or has insufficient observed confirmations. Do not mark the payment verified. |
| `refused` | `1` | The evidence is inconsistent, malformed, ambiguous, or contradicts the expectation. |
| CLI usage error | `64` | Required command options are missing, repeated, or invalid. |

Results are structured JSON. Important fields include `code`, `checks`, `expected`, `evidence`, `claims`, `limitations`, and `source`. Stale provider data or a chain reorganization can also produce a refusal. Resolve the inconsistency and collect fresh evidence.

The adapter computes L2 block depth with this formula.

```text
observed head block number - receipt block number + 1
```

This counts L2 block depth. It does not establish Ethereum L1 settlement, a safe/finalized rollup state, or permanent protection from reorganizations. Results are observations at a point in time.

## Verification scope

The verifier applies seven checks.

1. The observed chain matches the expected chain. Transaction chain ID must agree when supplied. RPC quantities must be canonical hex values up to 256 bits.
2. The receipt and transaction hashes exactly match the expected hash, and receipt status is explicitly successful.
3. Receipt and transaction agree about submitter, target, block hash, block number, and transaction index.
4. The block obtained **by height** matches the receipt and lists the transaction exactly once at the reported index. Looking up a block only by its old hash would be insufficient for this check.
5. Every receipt log is well-formed and bound to the same transaction and block. Removed logs and repeated log indices are refused.
6. Exactly one ERC-20 Transfer event from the expected contract is present. Its topic layout, address padding, sender, recipient, and exact integer amount must all match.
7. Observed confirmations meet the explicit policy.

The verifier recognizes the established ERC-20 `Transfer(address,address,uint256)` topic.

```text
0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef
```

Amounts are handled using `BigInt`, without floating-point conversion. Fractional, exponential, zero, negative, and out-of-range expected amounts are refused. Zero-address mint/burn expectations are outside the payment scope. Contract-creation transactions are also outside this adapter's scope.

### Ambiguity fails closed

Two matching Transfer events are not silently merged or treated as one payment. Any transaction with more than one Transfer event emitted by the expected token is refused by this deliberately narrow single-transfer adapter, including legitimate batch payments, split payments, or swaps. Those require a separate policy that describes the full expected set of effects.

Well-formed events from other contracts are allowed, but they do not establish payment by the expected asset. The adapter does not promise that the checked Transfer is the transaction's only economic effect, that balances changed exactly as expected for an unusual token, or that no approvals were changed elsewhere in the same transaction.

## Use the pure API

```javascript
import {
  verifyTransferEvidence,
  collectRpcEvidence,
} from './scripts/verify-base-receipt.mjs';

const expected = {
  chainId: '84532',
  txHash: transactionHash,
  token: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  from: tokenSender,
  to: intendedRecipient,
  amountBaseUnits: '1000000',
  minConfirmations: 2,
};

const observations = await collectRpcEvidence({
  rpcUrl: process.env.RPC_URL,
  expected,
});
const result = verifyTransferEvidence(observations);
if (result.status !== 'verified') {
  // Keep fulfillment or payment-completion state unresolved/refused as appropriate.
}
```

`verifyTransferEvidence` is deterministic and does no network or filesystem work. Its inputs correspond to the following RPC results.

```javascript
{
  expected,
  chainId,           // eth_chainId result
  receipt,           // eth_getTransactionReceipt result, or null
  transaction,       // eth_getTransactionByHash result, or null
  block,             // eth_getBlockByNumber(receipt.blockNumber, false), or null
  headBlockNumber,   // eth_blockNumber result
}
```

`collectRpcEvidence` reads `eth_chainId`, `eth_getTransactionReceipt`, `eth_getTransactionByHash`, `eth_blockNumber`, and `eth_getBlockByNumber`. It checks the endpoint's chain identity first, uses request IDs to match responses, bounds JSON responses, and applies request timeouts. A provider error leaves the CLI result pending.

The API's caller must supply the canonical block fetched by number. The pure function cannot tell how a caller obtained a JavaScript object, and no JSON file can prove its own provenance.

## Offline replay

Store a sanitized JSON object matching the API above. Use RPC hex values and string amounts. Never export signed payloads. Replay the file using the fixture option.

```bash
node scripts/verify-base-receipt.mjs --fixture path/to/evidence.json
```

Payment flags can override `fixture.expected` for boundary checks.

```bash
node scripts/verify-base-receipt.mjs \
  --fixture path/to/evidence.json \
  --min-confirmations 100
```

Fixture output is explicitly marked `source.mode: "fixture-replay"` and `source.liveChainRead: false`, even when its internal consistency status is verified. Recorded real observations can become stale. Synthetic fixtures and hand-edited fixtures are not proof of a public-chain payment.

## Functional verification

```bash
node --test tests/receipt-verifier.test.mjs
```

The suite uses synthetic fixtures and a local HTTP mock. It covers exact matches, wrong chains and assets, wrong parties and amounts, transaction failure, receipt/body/block inconsistencies, missing evidence, confirmation thresholds, ABI and hex validation, duplicate/ambiguous events, CLI exit statuses, and the read-only RPC method set. It does not contact public networks, move funds, or assess cryptographic hardness.

## Primary references

Reviewed on 22 December 2026.

- [Circle USDC deployment addresses](https://developers.circle.com/stablecoins/usdc-contract-addresses).
- [Base network details](https://docs.base.org/get-started/connect-to-base).
- [Ethereum JSON-RPC receipt and log definitions](https://ethereum.org/developers/docs/apis/json-rpc/).
- [ERC-20 specification and Transfer event layout](https://eips.ethereum.org/EIPS/eip-20).
