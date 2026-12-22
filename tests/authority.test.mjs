import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewGrant } from '../lib/authority.mjs';
import { BASE_SEPOLIA_USDC as asset } from '../scripts/verify-base-receipt.mjs';

const payer = '0x' + '11'.repeat(20);
const recipient = '0x' + '22'.repeat(20);
const agent = '0x' + '33'.repeat(20);
const module = '0x' + '44'.repeat(20);
const chain = 'eip155:84532';
const expectation = {
  module,
  agent,
  operation: 'erc20.transfer',
  request: {
    intentId: 'report-1',
    requestId: 'original-1',
    amount: '1000000',
    resourceId: 'weather',
    chain,
    asset,
    payer,
    recipient,
  },
  policy: {
    id: 'approved-v1',
    allowedChain: chain,
    allowedAsset: asset,
    allowedRecipient: recipient,
    allowedPayer: payer,
    allowedResource: 'weather',
    perPaymentLimit: '2000000',
    budgetLimit: '5000000',
    expiresAt: '2026-12-23T00:00:00.000Z',
  },
};

test('unsupported operations, unbounded amounts and extra instructions never reach the grant reader', async () => {
  const client = {
    getChainId() {
      assert.fail('Unexpected lookup');
    },
  };
  for (const overrides of [
    { operation: 'approve' },
    { operation: 'delegatecall' },
    { callData: '0x' },
    { request: { ...expectation.request, value: '10' } },
    { request: { ...expectation.request, amount: String(2n ** 256n - 1n) } },
    { request: { ...expectation.request, amount: '2e6' } },
    { policy: { ...expectation.policy, expiresAt: null } },
  ]) {
    const result = await reviewGrant({ client, ...expectation, ...overrides });
    assert.equal(result.code, 'UNSUPPORTED_SCOPE');
    assert.equal(result.authorizesExecution, false);
  }
});

test('wrong chain, missing data and a changed block cannot yield a grant match', async () => {
  const review = (client) => reviewGrant({ client, ...expectation });
  assert.equal((await review({ getChainId: async () => 8453 })).code, 'CHAIN_MISMATCH');
  const client = {
    getChainId: async () => 84532,
    getBlock: async ({ blockTag }) => ({
      number: 87n,
      timestamp: 1_797_948_000n,
      hash: '0x' + (blockTag ? '01' : '02').repeat(32),
    }),
    readContract: async () => {
      throw new Error('Transport internals');
    },
  };
  const absent = await review(client);
  assert.equal(absent.status, 'pending');
  assert.equal(absent.code, 'AUTHORITY_UNAVAILABLE');
  assert.doesNotMatch(JSON.stringify(absent), /Transport internals/);
  const names = [];
  const values = { inspect: [], getModulesPaginated: [] };
  client.readContract = async ({ functionName, blockNumber, abi }) => {
    names.push(functionName);
    assert.equal(blockNumber, 87n);
    assert.equal(abi[0].stateMutability, 'view');
    return values[functionName];
  };
  assert.equal((await review(client)).code, 'OBSERVATION_CHANGED');
  assert.deepEqual(names, [
    'inspect',
    'asset',
    'chainId',
    'getModulesPaginated',
    'getOwners',
    'getThreshold',
    'allowance',
  ]);
});
