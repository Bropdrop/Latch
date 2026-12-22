# Coinbase integration evidence

Reviewed 22 December 2026. The public documentation describes capabilities that depend on the active account, network, server and execution mode. The local tests use mocks. The live network probe reads a public Base Sepolia block.

## Wallet MCP

The [Coinbase Wallet MCP guide](https://docs.cdp.coinbase.com/ai-agents/coinbase-for-agents/wallet-mcp) describes spending controls, payment recovery, long-running resources and safe retry behavior. The [Wallet MCP reference](https://docs.cdp.coinbase.com/coinbase-for-agents/wallet-mcp/skill.md) describes status fields, supported chains and tools. The [installation reference](https://docs.cdp.coinbase.com/coinbase-for-agents/wallet-mcp/references/install.md) identifies `https://wallet-mcp.coinbase.com` as the remote service.

| Mode | Documented behavior | PayLatch scope |
| --- | --- | --- |
| Approval | The user reviews a request. For x402, completion uses the original `requestId`. Persisted results can be returned on retry. | Read `get_request_status` for an existing request. No initiation, approval or completion call. |
| Eligible agent wallet | x402 initiation can pay inline. Autonomous payments have no generic result replay or equivalent of the transfer idempotency contract. | Excluded from the adapter. A lost response calls for original status and transaction evidence. |
| Local Agent Wallet | x402 payment tools are unavailable in this mode. | Excluded. No alternative wallet or signing path. |

Coinbase describes a ten-minute pending context from initiation and a thirty-minute result cache from persistence for approval-based completion. Check the specific `approveBy` deadline. Expiry leaves the historical payment question open. Autonomous `send`, `send_calls` and `swap` have a separate 24-hour idempotency record. Applying that rule to x402 initiation could create another payment.

For asynchronous sellers, the guide describes response metadata including `Location`, `Retry-After`, links and job identifiers. Its central warning is “Payment acceptance does not guarantee delivery.” PayLatch demonstrates recovery through a specific cooperating seller contract. The adapter never treats an arbitrary link or another call to a paid endpoint as a safe retry.

The [MCP tools specification](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) defines tool invocations and structured or text results. The [TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) supplies the client contract. The [adapter notes](COINBASE.md) describe the accepted response subset and remaining validation questions.

## x402

- The [CDP Facilitator table](https://docs.cdp.coinbase.com/x402/seller/facilitator) lists Base Sepolia `eip155:84532` for [exact](https://docs.x402.org/schemes/exact) fixed-price payments. Wallet MCP availability is checked separately and depends on deployment. Usage pricing, capture, escrow, batches and non-EVM networks need different reconciliation rules.
- [Settlement pending and reconciliation](https://docs.cdp.coinbase.com/x402/seller/settlement-pending) describes a non-terminal facilitator result. A seller-side SDK can perform bounded reconciliation using the original payment. This read-only buyer demonstration never stores or resends a signed payload.
- [Testing your x402 resource](https://docs.x402.org/guides/testing-your-x402-resource) addresses duplicate processing and settlement errors. The [payment-identifier extension](https://docs.x402.org/extensions/payment-identifier) is optional and requires seller support. Local request uniqueness alone cannot enforce merchant idempotency.

## Chain and asset

[Base network details](https://docs.base.org/get-started/connect-to-base) identify chain 84532 and the public Base Sepolia RPC. [Circle's USDC contract list](https://developers.circle.com/stablecoins/usdc-contract-addresses) identifies testnet USDC at `0x036CbD53842c5426634e7929541eC2318f3dCF7e`. The adapter pins both identifiers. See the [receipt checks](LIVE_RECEIPT.md) for the ERC-20 and JSON-RPC references.

## Evidence classification

| Item | What it establishes | Outside its scope |
| --- | --- | --- |
| Vendor documentation | Stated integration behavior at review time | Actual account capability, defect or exploit |
| Synthetic scenario and replay | Agreement with the supplied bounded sequence | Authenticity, completeness or a public payment |
| Local SDK and coordinator tests | Exercised behavior with controlled responses | A live Wallet MCP schema or authenticated wallet |
| [Network probe](../verification/network.json) | One provider returned a chain ID and latest block | Any individual transfer or consensus verification |
| Matching live receipt, when available | A provider reported the expected transfer at observed depth | Independent finality, human approval or delivery |
| Merchant result | A cooperating seller returned matching identifiers and content | Truth, quality or legal acceptance |
| File checksum | File integrity relative to a known digest | Provenance or a trusted signature |

The review request is feedback on how to bind intent, provider status, transfer evidence and delivery, plus a small authorized testnet collaboration. This work makes no claim of a Coinbase vulnerability or endorsement.
