// Read-only adapter for a trusted viem PublicClient and operator-pinned module.
// The caller supplies the public client. This file imports no wallet or signer.
import { BASE_SEPOLIA_USDC as USDC, BASE_SEPOLIA_CHAIN_ID } from '../scripts/verify-base-receipt.mjs';
const CHAIN = 'eip155:' + BASE_SEPOLIA_CHAIN_ID;
const SENTINEL = '0x0000000000000000000000000000000000000001';
const only = (o, keys) => o && Object.keys(o).every((k) => keys.includes(k));
const id = (s) => typeof s === 'string' && /^[a-zA-Z0-9:._/-]{1,128}$/.test(s);
const address = (s) => typeof s === 'string' && /^0x[0-9a-f]{40}$/i.test(s) && !/^0x0{40}$/i.test(s);
const same = (a, b) => address(a) && address(b) && a.toLowerCase() === b.toLowerCase();
const units = (n) => typeof n === 'string' && /^[1-9][0-9]{0,38}$/.test(n) && BigInt(n) < 2n ** 128n;
const field = (type, name = '') => ({ type, name });
const tuple = (entries) => ({
  type: 'tuple',
  components: Object.entries(entries).map(([name, type]) => field(type, name)),
});
const reads = {
  inspect: [
    ['string'],
    [
      tuple({
        safe: 'address',
        agent: 'address',
        recipient: 'address',
        perPaymentLimit: 'uint128',
        budgetLimit: 'uint128',
        expiresAt: 'uint64',
        policyId: 'string',
        resourceId: 'string',
      }),
      tuple({ requestId: 'string', amount: 'uint128', used: 'bool' }),
      field('uint128'),
      field('bool'),
    ],
  ],
  asset: [[], [field('address')]],
  chainId: [[], [field('uint256')]],
  getModulesPaginated: [
    ['address', 'uint256'],
    [field('address[]'), field('address')],
  ],
  getOwners: [[], [field('address[]')]],
  getThreshold: [[], [field('uint256')]],
  allowance: [['address', 'address'], [field('uint256')]],
};

function scoped({ module, agent, operation, request: r, policy: p }) {
  return (
    operation === 'erc20.transfer' &&
    address(module) &&
    address(agent) &&
    only(r, [
      'intentId',
      'requestId',
      'chain',
      'asset',
      'payer',
      'recipient',
      'amount',
      'resourceId',
      'purpose',
    ]) &&
    only(p, [
      'id',
      'allowedPayer',
      'allowedChain',
      'allowedAsset',
      'allowedRecipient',
      'allowedResource',
      'perPaymentLimit',
      'budgetLimit',
      'expiresAt',
      'rollingWindowMs',
      'minimumConfirmations',
    ]) &&
    id(r?.intentId) &&
    id(r.requestId) &&
    id(r.resourceId) &&
    id(p?.id) &&
    r.chain === CHAIN &&
    p.allowedChain === CHAIN &&
    same(r.asset, USDC) &&
    same(p.allowedAsset, USDC) &&
    !same(r.payer, agent) &&
    !same(r.recipient, agent) &&
    !same(r.payer, r.recipient) &&
    same(r.payer, p.allowedPayer) &&
    same(r.recipient, p.allowedRecipient) &&
    r.resourceId === p.allowedResource &&
    units(r.amount) &&
    units(p.perPaymentLimit) &&
    units(p.budgetLimit) &&
    BigInt(r.amount) <= BigInt(p.perPaymentLimit) &&
    BigInt(p.perPaymentLimit) <= BigInt(p.budgetLimit) &&
    typeof p.expiresAt === 'string' &&
    Number.isFinite(Date.parse(p.expiresAt)) &&
    new Date(p.expiresAt).toISOString() === p.expiresAt
  );
}

/**
 * Compare a transfer expectation to the grant as observed at one L2 height.
 * A match is never an authorization, signature, proof of payment or identity.
 */
export async function reviewGrant({ client, ...expectation }) {
  const result = (status, code, evidence = {}) => ({
    status,
    code,
    scope: 'safe-module-read-only',
    authorizesExecution: false,
    ...evidence,
  });
  let e;
  try {
    e = structuredClone(expectation);
  } catch {
    return result('refused', 'UNSUPPORTED_SCOPE');
  }
  if (
    Object.keys(e).some((k) => !['module', 'agent', 'request', 'policy', 'operation'].includes(k)) ||
    !scoped(e)
  )
    return result('refused', 'UNSUPPORTED_SCOPE');
  const { module, agent, operation, request: r, policy: p } = e;
  try {
    if ((await client.getChainId()) !== 84532) return result('refused', 'CHAIN_MISMATCH');
    const { number, hash, timestamp } = await client.getBlock({ blockTag: 'latest' });
    if (typeof number !== 'bigint' || typeof timestamp !== 'bigint' || !/^0x[0-9a-f]{64}$/i.test(hash))
      return result('pending', 'BLOCK_UNAVAILABLE');

    const read = (address, name, ...args) => {
      const [inputTypes, outputs] = reads[name];
      const abi = [
        {
          type: 'function',
          name,
          stateMutability: 'view',
          inputs: inputTypes.map((t) => field(t)),
          outputs,
        },
      ];
      return client.readContract({ address, abi, functionName: name, args, blockNumber: number });
    };
    const [route, grant, committed, stopped] = await read(module, 'inspect', r.intentId);
    const token = await read(module, 'asset');
    const chainId = await read(module, 'chainId');
    const [modules, next] = await read(r.payer, 'getModulesPaginated', SENTINEL, 2n);
    const owners = await read(r.payer, 'getOwners');
    const threshold = await read(r.payer, 'getThreshold');
    const allowance = await read(USDC, 'allowance', r.payer, agent);
    const end = await client.getBlock({ blockNumber: number });
    if (end.hash !== hash || end.number !== number || (await client.getChainId()) !== 84532)
      return result('pending', 'OBSERVATION_CHANGED');

    const observed = {
      observedAt: new Date().toISOString(),
      block: { number: String(number), hash, timestamp: String(timestamp) },
      module,
      operation,
      intentId: r.intentId,
      asset: token,
      chainId: String(chainId),
      route: {
        ...route,
        perPaymentLimit: String(route.perPaymentLimit),
        budgetLimit: String(route.budgetLimit),
        expiresAt: String(route.expiresAt),
      },
      grant: { ...grant, amount: String(grant.amount) },
      committed: String(committed),
      stopped,
      otherAuthority: {
        owners,
        threshold: String(threshold),
        modules,
        truncated: !same(next, SENTINEL),
        agentAllowance: String(allowance),
        otherAllowances: 'unexamined',
        otherAccounts: 'outside scope',
      },
    };
    if (
      chainId !== 84532n ||
      !same(token, USDC) ||
      !same(route.safe, r.payer) ||
      !same(route.agent, agent) ||
      !same(route.recipient, r.recipient) ||
      route.policyId !== p.id ||
      route.resourceId !== r.resourceId ||
      route.perPaymentLimit !== BigInt(p.perPaymentLimit) ||
      route.budgetLimit !== BigInt(p.budgetLimit) ||
      route.expiresAt * 1000n !== BigInt(Date.parse(p.expiresAt))
    )
      return result('refused', 'ROUTE_MISMATCH', observed);
    if (stopped !== false || timestamp >= route.expiresAt || route.expiresAt - timestamp > 2_592_000n)
      return result('refused', 'ROUTE_INACTIVE', observed);
    if (
      owners.some((owner) => same(owner, agent)) ||
      threshold < 1n ||
      threshold > BigInt(owners.length) ||
      allowance !== 0n ||
      modules.length !== 1 ||
      !same(modules[0], module) ||
      !same(next, SENTINEL)
    )
      return result('refused', 'AUTHORITY_CONFLICT', observed);
    if (
      grant.requestId !== r.requestId ||
      grant.amount !== BigInt(r.amount) ||
      committed < grant.amount ||
      committed > route.budgetLimit
    )
      return result('refused', 'GRANT_MISMATCH', observed);
    if (grant.used !== false) return result('refused', 'GRANT_USED', observed);
    return result('matched', 'UNUSED_GRANT_OBSERVED', observed);
  } catch {
    return result('pending', 'AUTHORITY_UNAVAILABLE');
  }
}
