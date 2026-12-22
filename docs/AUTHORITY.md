# One delegated route through Safe

A person reviewing an agent purchase needs to know exactly what the agent could spend, who set that limit and which other routes can still move funds. This experiment exercises one narrowly scoped [Safe module](https://docs.safe.global/advanced/smart-account-modules) in an isolated EVM. It uses the Safe 1.5.0 singleton and proxy from the official package, a PayLatch module and a synthetic token call recorder. It is separate from the Wallet MCP observer and the browser lab.

**No contract has been deployed to a network.** The tests simulate the call frame after Safe owner authorization. They do not obtain a person's approval, authenticate a signer, exercise an owner signature or configure an account. The module is unaudited. Enabling a Safe module is a highly privileged operation. Do not enable this prototype on a funded account.

## Run the experiment

Use Node 24 from the repository root. The first command installs isolated, lockfile-pinned test tools under `contracts/`. The remaining steps run locally.

```sh
npm --prefix contracts ci --ignore-scripts
npm --prefix contracts test
node --test tests/authority.test.mjs
```

To capture a new synthetic before/after record, run the following from the repository root with a fresh destination.

```sh
SAFE_TRACE="$PWD/safe-run.json" node --test contracts/safe.test.mjs
```

The harness compiles `PayLatchModule.sol` and `TestToken.sol`. EthereumJS executes EVM calls in memory with chain ID 84532 and the Cancun instruction set. No live RPC, wallet or blockchain is involved. Heights and hashes are simulated counters. The token only records the caller, recipient and cumulative amount. It has no balances and cannot establish a payment. Viem encodes and decodes the contract interfaces.

Inspect the first case. The Safe grants 10,000,000 units for `report-42` and `original-42`. The read result goes from `UNUSED_GRANT_OBSERVED` to `GRANT_USED` after a single delegated call. A repeat reverts. The recorded total remains 10,000,000 after the Safe stops the route. Other cases exercise the cap, expiry boundary, wrong chain, changed request and policy, unsupported calls, competing routes and token failure.

## What a human must review

| Term | Enforced through this module |
| --- | --- |
| Principal and agent | One Safe and one distinct agent address. Only the Safe can approve an exact grant or permanently stop the module. Only the designated agent can consume a grant. |
| Chain and asset | Base Sepolia, `eip155:84532`, and the [Circle testnet USDC contract](https://developers.circle.com/stablecoins/usdc-contract-addresses) at `0x036CbD53842c5426634e7929541eC2318f3dCF7e`. |
| Action | One ERC-20 `transfer` to the configured recipient with zero native value using Safe operation `Call`. The agent supplies only an intent ID. There is no arbitrary target, approval, delegatecall or batch entry point. |
| Binding | Fixed policy ID and resource ID. Each approval binds a unique intent and request to an exact positive integer amount. These identifiers are labels chosen by the approving host. Their existence proves no external entitlement. |
| Limits | Every grant fits the per-payment ceiling. Approvals consume a lifetime budget, including unused grants. Neither refunds nor time restore it. This deliberately stricter cap is independent of the coordinator's rolling budget. |
| Expiry and stop | Expiry lies within 30 days of construction. Approval and execution both require an active route before the deadline. Stopping blocks future use and preserves past execution. |

The module passes its own encoded transfer to [Safe's module entry point](https://docs.safe.global/reference-smart-account/modules/execTransactionFromModuleReturnData). It marks the grant used before the external call and requires both a successful Safe call and a true token result. A revert rolls back both effects. A timeout outside the EVM gives no such assurance. Continue to reconcile the original request.

## Read-only operator check

The host must independently pin the expected module address, implementation, Safe, agent, request and policy. Use a trusted [viem public client](https://viem.sh/docs/contract/readContract) without a signer. The adapter accepts the request and policy shapes used by the coordinator, restricted to public identifiers, canonical decimal quantities and a UTC expiry aligned to a whole second. The module and reader accept only 1 to 128 ASCII letters, digits and characters from `:_./-` for each policy, resource, intent or request ID. Case matters.

```js
import { reviewGrant } from './lib/authority.mjs';

const report = await reviewGrant({
  client, module: expectedModuleAddress, agent: delegatedAddress,
  request, policy, operation: 'erc20.transfer',
});
```

The adapter reads the module, Safe owners, threshold, first two module entries and direct allowance from the Safe to the agent at one height. It rechecks the block hash and chain ID. Missing observations stay pending. Mismatches are refused. A match describes the observed block only and always returns `authorizesExecution: false`. The client and selected deployment remain trust dependencies. This check cannot authenticate bytecode, prove current availability, preclude a reorganization or establish who controls an address. Publishing a new grant is outside this adapter.

## Remaining authority

- The module rejects an agent who is a direct Safe owner, any other enabled module and any direct allowance from that Safe to the agent for the configured token. Those routes might still operate independently.
- Owner signatures, contract owners, recovery or fallback mechanisms and their controllers require separate review. The owner threshold does not establish that a human approved the grant. An agent with indirect control of another route may still spend independently.
- Other allowances, permits, tokens, wallets, chains and other deployments remain outside this limit. Neither the module nor the reader can enumerate all authorities. Duplicate intent protection is local to this deployment.
- There is no path here to sign a Wallet MCP purchase or satisfy an x402 challenge. A future testnet collaboration would need an agreed account type, owner authentication, deployment review, provider request binding and payment-mode support before execution could be considered.

Sources checked for this experiment include the Safe references above, the [Safe 1.5.0 package](https://www.npmjs.com/package/@safe-global/safe-smart-account/v/1.5.0) and [EthereumJS EVM](https://www.npmjs.com/package/@ethereumjs/evm). The exact package versions and integrity metadata are in `contracts/package-lock.json`.
