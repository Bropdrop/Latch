# Draft for the Coinbase Developer Platform team

**Subject**  Can an agent recover its purchase after the response disappears?

Hello Wallet MCP and x402 teams,

I built [PayLatch](https://github.com/Bropdrop/Latch) around a failure case from your documentation. An agent buys a report, loses the HTTP response and restarts. What can it safely do next?

In the demo, the restarted worker cannot issue another instruction. A matching receipt converts the hold into spend. The report is still missing until a cooperating seller returns it through the original job. The logs show one payment and two read-only requests.

The scenarios are synthetic. I tested the Wallet MCP adapter with a local SDK server and checked public Base Sepolia network availability. I’d like to validate the following questions with your team.

- Which approval-based x402 requests expose an original request ID, final status and transaction hash together?
- Can a client retrieve an already persisted result through a read-only operation that cannot initiate payment?

Would you be open to a small testnet exercise with one fixed-price seller, one dropped response and a comparison of the resulting records?

David Boyd  <br>
Ground Truth
