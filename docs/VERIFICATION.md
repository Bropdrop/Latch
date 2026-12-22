# Verification record for PayLatch 0.2

See [results.json](../verification/results.json) for the complete tested source revision, timestamp, Node version, pass counts and SHA-256 file digests. The following evidence commit packages those sources, recorded outputs and the rendered PDF. The portable ZIP omits Git history, hosting metadata, installed packages and its own ZIP. Its download control serves the included brief.

## Checks anyone can repeat

```sh
node scripts/check-review.mjs
node --test tests/*.test.mjs
node scripts/recover-purchase.mjs
node scripts/verify-base-receipt.mjs --help
```

The first command checks revision metadata, digests, [the exported lab run](../verification/lab.json), [the restarted ledger](../verification/recovery.json), [a Safe grant](../verification/authority.json) and [the public network observation](../verification/network.json). It works offline. An attacker able to replace an entire archive can replace its manifest. The hashes check integrity against the supplied manifest and convey no trusted identity.

The receipt CLI and lab still run separately from the SQLite coordinator. The complete test suite uses Node 22.13+ because it needs built-in SQLite. The recorded run used Node 24 on Linux. For independent checks of Safe and the official MCP SDK, see [the Safe harness](AUTHORITY.md) and [the SDK instructions](COINBASE.md).

| Recorded evidence | Result and scope |
| --- | --- |
| [Core TAP](../verification/test-results.tap) | 146 passing tests of the reducer, replay, receipts, concurrent workers, process termination, provider adapter, seller recovery and read-only grant inspection. Mock services run on loopback. |
| [Contract TAP](../verification/authority.tap) | 8 passing EVM tests against Safe 1.5.0 and a synthetic token recorder. No owner signature or deployed account. |
| [Browser log](../verification/browser.txt) | Headless Chromium at 320, 390, 820, 1024 and 1440 CSS pixels. All eight cases completed and replayed at 390 and 1440. Tests exercise download, changed JSON refusal, reimport, pause, reset and horizontal fit. These are simulated viewports. |
| [SDK output](../verification/wallet-sdk.txt) | Official TypeScript MCP SDK, in-memory server and a pending decision. No authenticated Wallet MCP connection. |
| [Base Sepolia](../verification/network.json) | One public RPC returned chain 84532 and a block. No authorized transaction was supplied. |

Actual captures show [the refused replacement](../verification/timeout.png), [the recovered result](../verification/recovered.png), [the inspector](../verification/replay.png) and [the phone layout](../verification/mobile.png).

## What changed after review

The original source passed 114 tests before edits. Independent examples exposed a case-sensitive EVM transfer allocation, a malformed event ID that broke the timeline, excessive nesting that blocked later observations, and a bundle whose scope notice could be replaced. Regression tests now cover these issues, sparse arrays, probes before authorization and a flood of retries. The receipt verifier also checks duplicate transaction positions in the block and strictly bounded RPC quantities. These are local implementation findings.

The coordinator guarantees at most one synthetic claim for the original purchase within a single database. It cannot guarantee exactly-once execution by another system. Status inspection is read-only and assumes a trusted operator and endpoints. Nothing here establishes live wallet capabilities, owner authentication, a public payment, content quality or independent finality.

## Build a fresh review pack

Use a clean source commit. The release scripts require Linux, Node 24, Python 3, ReportLab, DejaVu Sans and Mono fonts, Python Playwright and Chromium. For just the core or the demo, use the commands above. Run the SDK check separately and retain its version and output. The network probe is a separate optional public observation. Preserve its capture time when reusing it.

```sh
npm --prefix contracts ci --ignore-scripts
python3 scripts/record-review.py
python3 scripts/build-review-brief.py
python3 scripts/package-review.py
```

The recorder refreshes tests, browser captures, ledger and EVM traces. It uses the existing network probe and SDK transcript. Temporary seller ports, observation times and delivery observation IDs vary across runs. Rebuilding from a different revision requires reviewing the recorded claims and updating the brief. The ZIP script selects the paths covered by the reviewed manifest plus the manifest, portable display metadata and PDF.
