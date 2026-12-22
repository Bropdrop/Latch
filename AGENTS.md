# PayLatch working instructions

Read README.md, CODEX_HANDOFF.md, docs/ENGINE.md and docs/LIVE_RECEIPT.md before implementation changes.

Keep authorization, settlement, delivery and refunds distinct. Preserve held reservations while an outcome is uncertain. Use exact integer token base units. Never treat a valid fixture replay or one RPC provider's report as independently authenticated payment truth.

The browser lab is wholly synthetic. Keep the visible scope notice. Real payment adapters require explicit provenance and must not reuse synthetic evidence flags.

Run `node --test tests/*.test.mjs` after changing the engine, scenarios or receipt verifier. Add focused regression coverage for concrete defects. Rebuild the review pack and update recorded test results when release source changes.

Never include credentials, seed phrases, private keys or signed spending payloads in source, logs or exported evidence. Do not send external messages, make a private review public, or authorize financial execution without the user's applicable authorization.

The portable review archive intentionally excludes `.openai` and `.git`. Preserve an existing hosting identity when working in a deployed Site checkout.
