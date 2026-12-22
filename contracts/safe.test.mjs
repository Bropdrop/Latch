// In-memory EVM message calls. No network, key material, signatures or transaction envelopes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Common, Hardfork, Mainnet } from '@ethereumjs/common';
import { createEVM, decodeRevertReason } from '@ethereumjs/evm';
import { createAddressFromString as addr, bytesToHex, hexToBytes } from '@ethereumjs/util';
import { encodeDeployData, encodeFunctionData, decodeFunctionResult, zeroAddress } from 'viem';
import solc from 'solc';
import { reviewGrant } from '../lib/authority.mjs';

const require = createRequire(import.meta.url);
const safe = require('@safe-global/safe-smart-account/build/artifacts/contracts/Safe.sol/Safe.json');
const proxy = require('@safe-global/safe-smart-account/build/artifacts/contracts/proxies/SafeProxy.sol/SafeProxy.json');
const sources = Object.fromEntries(
  ['PayLatchModule.sol', 'TestToken.sol'].map((path) => [
    path,
    { content: readFileSync(new URL(path, import.meta.url), 'utf8') },
  ]),
);
const { contracts, errors } = JSON.parse(
  solc.compile(
    JSON.stringify({
      language: 'Solidity',
      sources,
      settings: {
        evmVersion: 'cancun',
        optimizer: { enabled: true },
        outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object'] } },
      },
    }),
  ),
);
assert.deepEqual(errors ?? [], []);
const latch = contracts['PayLatchModule.sol'].PayLatchModule;
const token = contracts['TestToken.sol'].TestToken;
const owner = '0x' + '11'.repeat(20);
const agent = '0x' + '22'.repeat(20);
const recipient = '0x' + '33'.repeat(20);
const asset = '0x036cbd53842c5426634e7929541ec2318f3dcf7e';
const intent = 'report-42',
  request = 'original-42',
  amount = 10_000_000n;
const now = 1_797_948_000n;
const grant = [intent, request, amount];

async function lab({ chainId = 84532, expiry = now + 3600n, agentOwner = false } = {}) {
  const common = new Common({ chain: { ...Mainnet, chainId }, hardfork: Hardfork.Cancun });
  const evm = await createEVM({ common });
  const header = { number: 1n, timestamp: now };
  async function run(caller, target, data, isStatic = false) {
    if (!isStatic) header.number += 1n;
    const res = await evm.runCall({
      block: { header },
      caller: addr(caller),
      to: target ? addr(target) : undefined,
      data: hexToBytes(data),
      gasLimit: 15_000_000n,
      isStatic,
    });
    const { exceptionError, returnValue } = res.execResult;
    if (exceptionError) throw Error(decodeRevertReason(returnValue).message ?? exceptionError.error);
    return target ? bytesToHex(returnValue) : res.createdAddress.toString();
  }
  const create = ({ abi, bytecode }, ...args) =>
    run(owner, null, encodeDeployData({ abi, bytecode, args }));
  async function call(address, abi, caller, functionName, args = [], view = false) {
    const data = await run(caller, address, encodeFunctionData({ abi, functionName, args }), view);
    return decodeFunctionResult({ abi, functionName, data });
  }
  // The Safe proxy and singleton use official artifacts. Only the token is a recorder.
  const payer = await create(proxy, await create(safe));
  const safeCall = (name, args) => call(payer, safe.abi, payer, name, args);
  await call(payer, safe.abi, owner, 'setup', [
    [agentOwner ? agent : owner],
    1n,
    zeroAddress,
    '0x',
    zeroAddress,
    zeroAddress,
    0n,
    zeroAddress,
  ]);
  await evm.stateManager.putCode(addr(asset), hexToBytes('0x' + token.evm.deployedBytecode.object));
  const policy = {
    id: 'human-v1',
    allowedChain: 'eip155:84532',
    allowedRecipient: recipient,
    allowedAsset: asset,
    allowedPayer: payer,
    allowedResource: 'weather',
    budgetLimit: '20000000',
    perPaymentLimit: '12000000',
  };
  const module = await create(
    { abi: latch.abi, bytecode: '0x' + latch.evm.bytecode.object },
    {
      safe: payer,
      agent,
      recipient,
      perPaymentLimit: BigInt(policy.perPaymentLimit),
      budgetLimit: BigInt(policy.budgetLimit),
      expiresAt: expiry,
      policyId: policy.id,
      resourceId: policy.allowedResource,
    },
  );
  policy.expiresAt = new Date(Number(expiry) * 1000).toISOString();
  // Simulate the post-approval Safe call frame. Owner authentication is outside these tests.
  await safeCall('enableModule', [module]);
  const client = {
    getChainId: async () => chainId,
    getBlock: async () => ({ ...header, hash: '0x' + header.number.toString(16).padStart(64, '0') }),
    readContract: async ({ address, abi, functionName, args, blockNumber }) => {
      assert.equal(blockNumber, header.number);
      return call(address, abi, owner, functionName, args, true);
    },
  };
  const args = {
    client,
    module,
    agent,
    policy,
    operation: 'erc20.transfer',
    request: {
      intentId: intent,
      requestId: request,
      chain: policy.allowedChain,
      asset,
      recipient,
      payer,
      amount: String(amount),
      resourceId: policy.allowedResource,
    },
  };
  return {
    payer,
    module,
    header,
    args,
    safeCall,
    asSafe: (fn, args) => call(module, latch.abi, payer, fn, args),
    asAgent: (fn, args) => call(module, latch.abi, agent, fn, args),
    asOther: (fn, args) => call(module, latch.abi, owner, fn, args),
    token: (fn, args) => call(asset, token.abi, owner, fn, args),
    raw: (data) => run(agent, module, data),
  };
}

test('Safe 1.5 module uses a grant once and only calls the fixed token, payer, recipient and amount', async () => {
  const s = await lab();
  assert.equal(await s.safeCall('VERSION'), '1.5.0');
  await s.asSafe('approve', grant);
  const before = await reviewGrant(s.args);
  assert.equal(before.code, 'UNUSED_GRANT_OBSERVED');
  assert.equal(before.authorizesExecution, false);
  await s.asAgent('execute', [intent]);
  assert.equal((await s.token('payer')).toLowerCase(), s.payer);
  assert.equal(await s.token('recipient'), recipient);
  assert.equal(await s.token('total'), amount);
  await assert.rejects(s.asAgent('execute', [intent]), /No unused grant/);
  const after = await reviewGrant(s.args);
  assert.equal(after.code, 'GRANT_USED');
  await s.asSafe('stop');
  assert.equal(await s.token('total'), amount);
  assert.equal((await reviewGrant(s.args)).code, 'ROUTE_INACTIVE');
  if (process.env.SAFE_TRACE)
    writeFileSync(
      process.env.SAFE_TRACE,
      JSON.stringify(
        {
          synthetic: true,
          source: 'In-memory EthereumJS EVM, Safe 1.5.0 and token recorder. No chain or signatures.',
          before,
          after,
          recordedUnitsAfterStop: String(await s.token('total')),
        },
        null,
        2,
      ) + '\n',
    );
});

test('agent lacks grant, renewal, stop and raw forwarding authority', async () => {
  const s = await lab();
  await assert.rejects(s.asAgent('approve', grant), /Only Safe/);
  await assert.rejects(s.asAgent('stop'), /Only Safe/);
  await assert.rejects(s.asAgent('execute', [intent]), /No unused grant/);
  await s.asSafe('approve', grant);
  await assert.rejects(s.asOther('execute', [intent]), /Only agent/);
  await assert.rejects(
    s.raw(encodeFunctionData({ abi: token.abi, functionName: 'transfer', args: [agent, amount] })),
    /revert/i,
  );
  assert.equal(await s.token('total'), 0n);
});

test('Safe approval cannot change an existing grant, reuse a request or exceed the lifetime budget', async () => {
  const s = await lab();
  const approve = (...args) => s.asSafe('approve', args);
  await assert.rejects(approve(intent, request, 0n), /Amount/);
  await assert.rejects(approve(intent, request, 12_000_001n), /Amount/);
  await approve(...grant);
  await assert.rejects(approve(intent, 'another', 3n), /Already bound/);
  await assert.rejects(approve('another', request, 3n), /Already bound/);
  await approve('next', 'second', amount);
  await s.asAgent('execute', [intent]);
  await assert.rejects(approve('last', 'third', 1n), /Budget/);
  await s.asSafe('stop');
  await assert.rejects(s.asAgent('execute', ['next']), /Inactive route/);
  await assert.rejects(approve('last', 'third', 1n), /Inactive route/);
  assert.equal(await s.token('total'), amount);
});

test('wrong chain and indefinite delegation fail at creation, expiry blocks use at the boundary', async () => {
  await assert.rejects(lab({ chainId: 8453 }), /Wrong chain/);
  await assert.rejects(lab({ expiry: 2n ** 64n - 1n }), /Invalid expiry/);
  const s = await lab();
  await s.asSafe('approve', grant);
  s.header.timestamp = now + 3600n;
  await assert.rejects(s.asAgent('execute', [intent]), /Inactive route/);
  assert.equal((await reviewGrant(s.args)).code, 'ROUTE_INACTIVE');
});

test('a false token result rolls back the entire Safe call and grant usage', async () => {
  const s = await lab();
  await s.asSafe('approve', grant);
  await s.token('setFailure', [true]);
  await assert.rejects(s.asAgent('execute', [intent]), /Transfer failed/);
  assert.equal(await s.token('total'), 0n);
  assert.equal((await reviewGrant(s.args)).code, 'UNUSED_GRANT_OBSERVED');
});

test('agent ownership, another module or an existing allowance prevent delegated use', async () => {
  const compromised = await lab({ agentOwner: true });
  await assert.rejects(compromised.asSafe('approve', grant), /Other authority/);
  const s = await lab();
  await s.asSafe('approve', grant);
  await s.token('setAllowance', [s.payer, agent, 1n]);
  await assert.rejects(s.asAgent('execute', [intent]), /Other authority/);
  assert.equal((await reviewGrant(s.args)).code, 'AUTHORITY_CONFLICT');
  await s.token('setAllowance', [s.payer, agent, 0n]);
  await s.safeCall('enableModule', [recipient]);
  await assert.rejects(s.asAgent('execute', [intent]), /Module scope/);
  assert.equal((await reviewGrant(s.args)).code, 'AUTHORITY_CONFLICT');
});

test('read adapter rejects changed request, amount, destination or policy even when the Safe has approved a grant', async () => {
  const { asSafe, args } = await lab();
  await asSafe('approve', grant);
  const review = (r = {}, p = {}) =>
    reviewGrant({ ...args, request: { ...args.request, ...r }, policy: { ...args.policy, ...p } });
  assert.equal((await review({ requestId: 'wrong' })).code, 'GRANT_MISMATCH');
  assert.equal((await review({ intentId: 'wrong' })).code, 'GRANT_MISMATCH');
  assert.equal((await review({ amount: '1' })).code, 'GRANT_MISMATCH');
  assert.equal((await review({ recipient: owner }, { allowedRecipient: owner })).code, 'ROUTE_MISMATCH');
  assert.equal((await review({}, { id: 'human-v2' })).code, 'ROUTE_MISMATCH');
});

test('module and reader agree on identifier grammar, including whitespace and length boundaries', async () => {
  const s = await lab();
  for (const id of ['', '  ', 'alias\n', 'é', 'x'.repeat(129)]) {
    await assert.rejects(s.asSafe('approve', [id, request, amount]), /Invalid identity/);
    await assert.rejects(s.asSafe('approve', [intent, id, amount]), /Invalid identity/);
    const report = await reviewGrant({ ...s.args, request: { ...s.args.request, intentId: id } });
    assert.equal(report.code, 'UNSUPPORTED_SCOPE');
  }
  const intentId = 'Az0:_./-'.repeat(16);
  await s.asSafe('approve', [intentId, request, amount]);
  const report = await reviewGrant({ ...s.args, request: { ...s.args.request, intentId } });
  assert.equal(report.code, 'UNUSED_GRANT_OBSERVED');
});
