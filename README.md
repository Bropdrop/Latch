# PayLatch

**The response disappeared. Did the agent pay?**

An agent buys a weather report for 10 USDC. The connection drops and the worker restarts. Repeating the purchase could charge the buyer twice. PayLatch holds the original budget, checks the original transfer and retrieves the report separately when the seller supports it.

[Engineering brief](dist/PayLatch_Coinbase_Engineering_Brief.pdf) · [Review pack](https://github.com/Bropdrop/Latch/raw/main/dist/PayLatch_Coinbase_Review_Pack.zip) · [Recovery trace](verification/recovery.json) · [Integration notes](docs/SOURCE_NOTES.md)

![Synthetic payment lab showing an uncertain 10 USDC payment, the attempted replacement refused and the original budget still held.](verification/timeout.png)

## Reproduce the incident

Use Node.js 24 for the reviewed environment. The core runs on Node 22.13+ with built-in SQLite. No wallet, funds or npm install are needed for these commands.

```sh
node scripts/check-review.mjs
node scripts/recover-purchase.mjs
node --test tests/*.test.mjs
python3 -m http.server 3000 --directory dist
```

Open [the payment lab](http://localhost:3000/). Choose **Timeout, then late settlement** and select **Step event**. Try a second purchase. Step twice to find the transfer. One more step delivers the report. Select **Inspect JSON** and **Verify bundle** to replay every decision, including the refusal.

The browser plays eight synthetic scenarios. The separate CLI reopens an actual SQLite file and fetches a result from a loopback seller. In the [CLI trace](verification/recovery.json), compare `before` with `evidence.purchases[0]`. The transfer and the charged amount stay fixed.

| Moment | Reserved | Gross spend | Report |
| --- | ---: | ---: | --- |
| Response missing after restart | 10 USDC | 0 USDC | Missing |
| Second claim and replacement refused | 10 USDC | 0 USDC | Missing |
| Matching receipt observed | 0 USDC | 10 USDC | Missing |
| Original seller job recovered | 0 USDC | 10 USDC | Received |

## What the evidence supports

| Component | Demonstrated boundary |
| --- | --- |
| [State engine](docs/ENGINE.md) | A duplicate callback cannot add a charge. A refund needs its own matching transfer and does not increase the rolling budget. A replay shows synthetic consistency only. |
| [SQLite coordinator](docs/COORDINATOR.md) | Five workers competed for two reservations. Three workers raced for one claim. A worker killed after commit could not claim again on restart. This guarantee covers one ledger on one trusted host. |
| [Wallet MCP observer](docs/COINBASE.md) | An existing approval-mode request can be inspected with a host-supplied SDK client. The only tool call is `get_request_status`. Local tests use a mock server. |
| [Base Sepolia verifier](docs/LIVE_RECEIPT.md) | Chain, contract, token sender, recipient, amount, status, block and depth must agree. The [public probe](verification/network.json) observed a block only. A single RPC cannot establish independent consensus. |
| [Delivery recovery](docs/RECOVERY.md) | A cooperating seller exposes read-only job and result endpoints. The adapter refuses redirects and payment challenges. An expired job leaves prior spend intact. |
| [Safe module](docs/AUTHORITY.md) | An isolated EVM exercises single-use grants against Safe 1.5.0 with simulated owner authority and a test token. Separate signing routes and other accounts remain outside this limit. |

[146 core tests](verification/test-results.tap) and [8 isolated EVM tests](verification/authority.tap) passed. [Verification notes](docs/VERIFICATION.md) cover commands, screenshots, source revision and limitations. The Safe tests need the optional tools pinned under `contracts/`.

## The Coinbase review request

Which approval-based x402 requests expose a transaction reference tied to the original request? Can a buyer retrieve a cached result through a read-only operation that cannot submit a first payment?

The proposed next step is a small Base Sepolia collaboration with one participating seller and a dropped HTTP response. A real Wallet MCP session, an authorized transfer and owner authentication are still untested. No transaction was signed or submitted. The observer and recovery tools cannot send funds. Do not enable the experimental module on a funded account.

Independent research by David Boyd, Ground Truth. Coinbase and x402 identify the integration context. No endorsement, security audit or vulnerability finding is implied. No open-source license is granted for the project. The bundled [Inter](dist/assets/LICENSE-Inter.txt) and [Lucide](dist/assets/LICENSE-Lucide.txt) assets retain their respective licenses.
