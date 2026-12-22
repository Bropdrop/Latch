# Recover an already purchased result

A payment may succeed while the HTTP response is lost. Polling a paid URL again can create another charge. In this example the buyer and a cooperating seller have already agreed on separate, read-only job endpoints. This is a PayLatch example protocol. It requires explicit seller support.

## Run the incident

```sh
node scripts/recover-purchase.mjs > recovery.json
node --test tests/recovery.test.mjs
```

The CLI reserves 10 demo USDC and commits a single claim to a temporary SQLite file. It closes and reopens that file before processing any response. A second claim and a replacement request both fail. A matching synthetic receipt confirms the original payment while delivery stays missing. A loopback seller reports the job ready and returns the original weather report. The application receives the text and checks it. The evidence retains only an identifier and a SHA-256 digest of the content. Neither the gross spend nor the transfer changes.

Read [the captured run](../verification/recovery.json). Compare `before` with `evidence.purchases[0]` and inspect `methods`. The convenience CLI recreates an isolated fixture each time. Its server and file are removed on exit. The [worker tests](COORDINATOR.md) separately kill a process after commit and exercise concurrent admission.

## Seller agreement

The trusted operator registers this public, non-secret metadata with the original purchase. The example domain and values below are illustrative.

```json
{
  "kind": "merchant-job-v1",
  "jobId": "weather-17",
  "statusUrl": "https://seller.example/jobs/weather-17/status",
  "resultUrl": "https://seller.example/jobs/weather-17/result",
  "expiresAt": "2026-12-22T14:30:00.000Z"
}
```

The record is immutable. Use `null` for a seller that lacks this capability. The operator must separately configure the trusted merchant origin. Never derive that decision from a returned URL. This narrow profile excludes private results, bearer links, credentials, query strings, fragments, payment headers, redirects and arbitrary paths. Only public job IDs of 1–80 ASCII letters, digits, underscores and hyphens are supported. Production use would need an authenticated seller agreement and a reviewed access model.

```js
import {recoverDelivery} from './lib/recovery.mjs';

const outcome = await recoverDelivery(ledger, originalRequestId, {
  merchantOrigin: 'https://seller.example'
});
// On success the application receives outcome.content. Keep it out of logs.
```

Only a recorded transfer is eligible. The local simulation requires an HTTP loopback origin at 127.0.0.1. Provider mode requires HTTPS and an observed payment. The trusted host chooses the origin, enforces egress restrictions and controls the clock. Both reads together have an eight-second deadline. Each JSON response is capped at 65,536 bytes.

1. `GET /jobs/{jobId}/status` must return 200 JSON with the matching `jobId`, `intentId`, `requestId`, `resourceId` and `transactionId`, plus `status: "ready"` and the originally registered `resultUrl`.
2. `GET /jobs/{jobId}/result` must return 200 JSON with the same five identities, a public `deliveryId` and a nonempty text `content`. A changed ID or digest conflicts with a prior delivery. The digest covers UTF-8 text and does not attest to authorship or correctness.

A pending status or HTTP 202 leaves delivery pending. A 410 or the seller deadline records expiry. An HTTP 402, redirect or unsupported response cannot trigger payment. Unavailable or mismatched evidence never changes payment or releases funds. A later lookup is an explicit operator action. Expiry does not imply that the buyer was never charged.

Coinbase approval-mode completion can submit a payment on first use, and autonomous x402 requests lack a universal result replay contract. This adapter uses neither mechanism. See the [source notes](SOURCE_NOTES.md).
