import test from 'node:test';
import assert from 'node:assert/strict';
import { isOriginalObservation, observeOriginal } from '../lib/coinbase.mjs';
import { TX, BLOCK, OTHER, fixture, mockRpc, request, policy } from './receipt-fixture.mjs';

const completed = { requestId: request.requestId, status: 'completed', txHash: TX };
const parameters = { mode: 'approval', request, policy };
const returning = (data) => ({ callTool: async () => ({ structuredContent: data, content: [] }) });

test('observes only the original approval, then matches its transfer after policy expiry', async (t) => {
  const rpc = await mockRpc(t);
  const calls = [];
  const client = {
    async callTool(call) {
      calls.push(call);
      return { structuredContent: { ...completed, body: 'discard-seller-content' }, content: [] };
    },
  };
  const changed = { ...request };
  const result = observeOriginal({
    ...parameters,
    request: changed,
    client,
    rpcUrl: rpc.url + '/private-path',
  });
  changed.recipient = OTHER;
  const report = await result;
  assert.deepEqual(calls, [{ name: 'get_request_status', arguments: { requestId: request.requestId } }]);
  assert.deepEqual(rpc.calls.find((c) => c.method === 'eth_getTransactionReceipt').params, [TX]);
  assert.equal(report.status, 'observed');
  assert.equal(report.transactionId, TX);
  assert.equal(report.policyId, policy.id);
  assert.equal(report.intentId, request.intentId);
  assert.equal(report.requestId, request.requestId);
  assert.equal(report.recipient, request.recipient);
  assert.equal(report.provider.status, 'completed');
  assert.equal(report.receipt.evidence.blockHash, BLOCK);
  assert.equal(report.receipt.claims.independentlyVerifiedConsensus, false);
  assert.ok(Date.parse(report.provider.observedAt) <= Date.parse(report.observedAt));
  assert.ok(isOriginalObservation(report));
  assert.throws(() => {
    report.receipt.evidence.confirmations = '1000';
  });
  const exported = JSON.stringify(report);
  assert.equal(isOriginalObservation(JSON.parse(exported)), false);
  assert.doesNotMatch(exported, /discard-seller-content|private-path/);
});

test('unsupported profile, synthetic assets and unbound purchases never call the wallet', async () => {
  let calls = 0;
  const client = {
    async callTool() {
      calls++;
    },
  };
  for (const overrides of [
    { mode: 'headless' },
    { mode: 'local' },
    { mode: undefined },
    { request: { ...request, asset: 'demo:usdc' } },
    { request: { ...request, chain: 'eip155:8453' } },
    { request: { ...request, payer: OTHER } },
    { request: { ...request, recipient: OTHER } },
    { request: { ...request, amount: '1000001' } },
    { request: { ...request, amount: 1000000 } },
    { policy: { ...policy, minimumConfirmations: 0 } },
  ]) {
    assert.equal((await observeOriginal({ ...parameters, client, ...overrides })).status, 'refused');
  }
  assert.equal(calls, 0);
});

test('pending states, expiry, conflicting provider metadata and caller flags cannot trigger RPC', async (t) => {
  const rpc = await mockRpc(t);
  for (const [data, code] of [
    [{ synthetic: true, success: true }, 'STATUS_UNRECOGNIZED'],
    [{ ...completed, synthetic: true, success: true }, 'PROVIDER_BINDING_MISMATCH'],
    [{ status: 'completed' }, 'TRANSACTION_REFERENCE_MISSING'],
    [{ ...completed, txHash: '0x1' }, 'INVALID_TRANSACTION_REFERENCE'],
    [{ ...completed, requestId: 'someone-else' }, 'REQUEST_ID_MISMATCH'],
    [{ ...completed, network: 'eip155:8453' }, 'PROVIDER_BINDING_MISMATCH'],
    [{ ...completed, scheme: 'upto' }, 'PROVIDER_BINDING_MISMATCH'],
    [{ ...completed, amountBaseUnits: '999999' }, 'PROVIDER_BINDING_MISMATCH'],
    ...[
      'signed',
      'accepted',
      'pending',
      'expired',
      'unknown',
      'reverted',
      'failed',
      'reconciliation_required',
    ].map((status) => [{ ...completed, status }, 'PROVIDER_' + status.toUpperCase()]),
  ]) {
    const report = await observeOriginal({ ...parameters, client: returning(data), rpcUrl: rpc.url });
    assert.equal(report.code, code);
    assert.notEqual(report.status, 'observed');
  }
  assert.equal(rpc.calls.length, 0);
});

test('provider and RPC outages are pending without spilling exception or reply text', async (t) => {
  const rpc = await mockRpc(t);
  for (const client of [
    undefined,
    {
      callTool: async () => {
        throw new Error('untrusted-diagnostic');
      },
    },
    { callTool: async () => ({ isError: true, structuredContent: completed }) },
    { callTool: async () => ({ content: [{ type: 'text', text: 'untrusted-diagnostic' }] }) },
  ]) {
    const report = await observeOriginal({ ...parameters, client, rpcUrl: rpc.url });
    assert.equal(report.status, 'pending');
    assert.doesNotMatch(JSON.stringify(report), /untrusted-diagnostic/);
  }
  assert.deepEqual(rpc.calls, []);
  const report = await observeOriginal({
    ...parameters,
    client: returning(completed),
    rpcUrl: 'http://127.0.0.1:1',
  });
  assert.equal(report.code, 'RPC_UNAVAILABLE');
  assert.equal(report.status, 'pending');
});

test('structured status or single JSON text result still requires sufficient exact RPC evidence', async (t) => {
  const data = fixture();
  const rpc = await mockRpc(t, data);
  const client = {
    callTool: async () => ({ content: [{ type: 'text', text: JSON.stringify(completed) }] }),
  };
  async function check() {
    return observeOriginal({ ...parameters, client, rpcUrl: rpc.url });
  }
  data.headBlockNumber = '0x64';
  const shallow = await check();
  assert.equal(shallow.code, 'INSUFFICIENT_CONFIRMATIONS');
  assert.equal(shallow.status, 'pending');
  data.headBlockNumber = '0x65';
  data.receipt.logs[0].address = OTHER;
  const wrongToken = await check();
  assert.equal(wrongToken.status, 'refused');
  assert.equal(wrongToken.code, 'TOKEN_MISMATCH');
});

test('durable provider observation consumes adapter output and leaves delivery separate', async (t) => {
  const { Coordinator } = await import('../lib/coordinator.mjs');
  const rpc = await mockRpc(t);
  const coordinator = new Coordinator({
    path: ':memory:',
    policy,
    mode: 'provider',
    client: returning(completed),
    rpcUrl: rpc.url,
  });
  t.after(() => coordinator.close());
  assert.equal(coordinator.registerOriginal(request).code, 'ORIGINAL_REGISTERED');
  assert.equal(coordinator.get(request.requestId).paymentStatus, 'uncertain');
  assert.equal((await coordinator.observe(request.requestId)).ok, true);
  const purchase = coordinator.get(request.requestId);
  assert.equal(purchase.paymentStatus, 'observed');
  assert.equal(purchase.transactionId, TX);
  assert.equal(purchase.deliveryStatus, 'not-received');
  const report = coordinator.exportEvidence().events.at(-1).data;
  assert.equal(report.receipt.evidence.blockHash, BLOCK);
  assert.equal(report.provider.status, 'completed');
});
