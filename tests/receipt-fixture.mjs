import { createServer } from 'node:http';
import { once } from 'node:events';
import { BASE_SEPOLIA_USDC, ERC20_TRANSFER_TOPIC } from '../scripts/verify-base-receipt.mjs';

export const TX = `0x${'ab'.repeat(32)}`;
export const BLOCK = `0x${'cd'.repeat(32)}`;
export const OTHER_HASH = `0x${'ef'.repeat(32)}`;
export const FROM = `0x${'11'.repeat(20)}`;
export const TO = `0x${'22'.repeat(20)}`;
export const OTHER = `0x${'33'.repeat(20)}`;
export const wordAddress = (value) => `0x${'0'.repeat(24)}${value.slice(2)}`;
export const wordInteger = (value) => `0x${BigInt(value).toString(16).padStart(64, '0')}`;

// Deliberately synthetic. No fixture in this test suite is public-chain evidence.
export function fixture() {
  const log = {
    address: BASE_SEPOLIA_USDC,
    topics: [ERC20_TRANSFER_TOPIC, wordAddress(FROM), wordAddress(TO)],
    data: wordInteger('1000000'),
    transactionHash: TX,
    blockHash: BLOCK,
    blockNumber: '0x64',
    transactionIndex: '0x0',
    logIndex: '0x0',
    removed: false,
  };
  return {
    expected: {
      chainId: '84532',
      token: BASE_SEPOLIA_USDC,
      from: FROM,
      to: TO,
      amountBaseUnits: '1000000',
      txHash: TX,
      minConfirmations: 2,
    },
    chainId: '0x14a34',
    headBlockNumber: '0x65',
    receipt: {
      transactionHash: TX,
      status: '0x1',
      from: FROM,
      to: BASE_SEPOLIA_USDC,
      blockHash: BLOCK,
      blockNumber: '0x64',
      transactionIndex: '0x0',
      logs: [log],
    },
    transaction: {
      hash: TX,
      from: FROM,
      to: BASE_SEPOLIA_USDC,
      chainId: '0x14a34',
      blockHash: BLOCK,
      blockNumber: '0x64',
      transactionIndex: '0x0',
    },
    block: { hash: BLOCK, number: '0x64', transactions: [TX] },
  };
}

export async function localRpc(t, respond) {
  const calls = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const call = JSON.parse(body);
    calls.push(call);
    const reply = respond(call);
    response.writeHead(reply.httpStatus ?? 200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(reply.body ?? { jsonrpc: '2.0', id: call.id, result: reply.result }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { url: `http://127.0.0.1:${server.address().port}`, calls };
}

// A separate synthetic test binding for the Wallet MCP adapter contract.
// These tests never contact Coinbase or a public node.
export const request = Object.freeze({
  requestId: 'test-request',
  intentId: 'test-intent',
  chain: 'eip155:84532',
  asset: BASE_SEPOLIA_USDC,
  payer: FROM,
  recipient: TO,
  amount: '1000000',
  resourceId: 'test-report',
  purpose: 'Test the observation boundary',
});
export const policy = Object.freeze({
  id: 'test-v1',
  allowedChain: request.chain,
  allowedAsset: request.asset,
  allowedPayer: FROM,
  allowedRecipient: TO,
  allowedResource: request.resourceId,
  perPaymentLimit: '1000000',
  budgetLimit: '3000000',
  minimumConfirmations: 2,
  rollingWindowMs: 86_400_000,
  expiresAt: '2024-01-01T00:00:00.000Z',
});

export function mockRpc(t, input = fixture()) {
  return localRpc(t, (call) => ({
    result: {
      eth_chainId: input.chainId,
      eth_getTransactionReceipt: input.receipt,
      eth_getTransactionByHash: input.transaction,
      eth_blockNumber: input.headBlockNumber,
      eth_getBlockByNumber: input.block,
    }[call.method],
  }));
}
