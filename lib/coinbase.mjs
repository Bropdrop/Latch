/**
 * Operator-side read adapter for a previously registered Wallet MCP approval.
 * The authenticated SDK client, RPC endpoint and binding come from trusted host
 * configuration. There is deliberately no method to import provider results.
 */
import { amount, freeze } from '../dist/engine.mjs';
import {
  BASE_SEPOLIA_CHAIN_ID,
  BASE_SEPOLIA_RPC,
  BASE_SEPOLIA_USDC,
  collectRpcEvidence,
  verifyTransferEvidence,
} from '../scripts/verify-base-receipt.mjs';

const chain = 'eip155:' + BASE_SEPOLIA_CHAIN_ID;
const tool = 'get_request_status';
const now = () => new Date().toISOString();
const statuses = new Set([
  'approval_required',
  'pending',
  'signed',
  'completed',
  'failed',
  'expired',
  'submitted',
  'accepted',
  'unknown',
  'reverted',
  'rejected',
  'reconciliation_required',
]);
const observations = new WeakSet();

// Guards the in-process handoff against plain JSON, including exported records.
// It does not authenticate the host, SDK transport, RPC, or a malicious process.
export function isOriginalObservation(value) {
  return observations.has(value);
}

function address(value) {
  return typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value) && !/^0x0{40}$/.test(value)
    ? value.toLowerCase()
    : null;
}

function id(value) {
  return (
    typeof value === 'string' &&
    /^[A-Za-z0-9_.:-]{1,256}$/.test(value) &&
    !['__proto__', 'prototype', 'constructor'].includes(value)
  );
}

// Snapshot the original expectation before any await. Expiry stops future
// authorization but must not prevent reconciliation of prior purchases.
function original(request, policy) {
  const payer = address(request.payer),
    recipient = address(request.recipient);
  const asset = address(request.asset);
  const { intentId, requestId, resourceId } = request;
  if (
    ![intentId, requestId, policy.id].every(id) ||
    typeof resourceId !== 'string' ||
    !resourceId ||
    request.chain !== chain ||
    policy.allowedChain !== chain ||
    asset !== BASE_SEPOLIA_USDC ||
    asset !== address(policy.allowedAsset) ||
    !payer ||
    payer !== address(policy.allowedPayer) ||
    !recipient ||
    recipient !== address(policy.allowedRecipient) ||
    payer === recipient ||
    resourceId !== policy.allowedResource ||
    !Number.isSafeInteger(policy.minimumConfirmations) ||
    policy.minimumConfirmations < 1 ||
    policy.minimumConfirmations > 1_000_000
  )
    return null;
  const units = amount(request.amount, 'amount', false);
  if (
    units > amount(policy.perPaymentLimit, 'perPaymentLimit', false) ||
    units > amount(policy.budgetLimit, 'budgetLimit', false)
  )
    return null;
  return {
    intentId,
    requestId,
    policyId: policy.id,
    chain,
    asset,
    payer,
    recipient,
    amount: units.toString(),
    minimumConfirmations: policy.minimumConfirmations,
  };
}

function statusData(reply) {
  if (reply.structuredContent !== undefined) return reply.structuredContent;
  // Some MCP servers return one JSON text block. Never extract values from
  // prose, forwarded headers, seller content, URLs, or untrusted instructions.
  const parts = reply.content;
  if (!Array.isArray(parts) || parts.length !== 1 || parts[0]?.type !== 'text') return null;
  const { text } = parts[0];
  if (typeof text !== 'string' || text.length > 32_768) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function conflicts(data, expected) {
  // Optional echoes can only narrow the original expectation.
  if ('synthetic' in data || data.success === false) return true;
  const fields = {
    intentId: expected.intentId,
    policyId: expected.policyId,
    mode: 'approval',
    scheme: 'exact',
    network: expected.chain,
    amount: expected.amount,
    amountBaseUnits: expected.amount,
  };
  for (const [key, value] of Object.entries(fields)) {
    if (key in data && data[key] !== value) return true;
  }
  for (const [key, value] of Object.entries({
    asset: expected.asset,
    token: expected.asset,
    assetContract: expected.asset,
    payer: expected.payer,
    sender: expected.payer,
    recipient: expected.recipient,
  })) {
    if (key in data && address(data[key]) !== value) return true;
  }
  return (
    ('chain' in data && !['base-sepolia', chain].includes(data.chain)) ||
    ('chainId' in data && ![BASE_SEPOLIA_CHAIN_ID, Number(BASE_SEPOLIA_CHAIN_ID)].includes(data.chainId))
  );
}

/**
 * Only a Wallet MCP 'completed' status with a transaction hash is eligible for
 * the separate RPC check. This is an intentionally narrow exact-transfer profile.
 */
export async function observeOriginal({ client, rpcUrl = BASE_SEPOLIA_RPC, request, policy, mode } = {}) {
  let binding;
  function finish(status, code, details = {}) {
    const observation = freeze({
      kind: 'wallet-mcp-observation',
      ...binding,
      ...details,
      status,
      code,
      observedAt: now(),
    });
    observations.add(observation);
    return observation;
  }
  try {
    binding = original(request, policy);
  } catch {
    /* invalid amounts or absent inputs */
  }
  if (!binding) {
    if ([request?.requestId, request?.intentId, policy?.id].every(id)) {
      binding = { requestId: request.requestId, intentId: request.intentId, policyId: policy.id };
    }
    return finish('refused', 'BINDING_UNSUPPORTED');
  }
  if (mode !== 'approval') return finish('refused', 'MODE_UNSUPPORTED');
  if (typeof client?.callTool !== 'function') return finish('pending', 'WALLET_MCP_UNAVAILABLE');

  let reply;
  try {
    reply = await client.callTool({ name: tool, arguments: { requestId: binding.requestId } }, undefined, {
      timeout: 15_000,
    });
  } catch {
    return finish('pending', 'WALLET_MCP_UNAVAILABLE');
  }
  const provider = { name: 'Coinbase Wallet MCP', tool, mode, observedAt: now() };
  const details = { provider };
  if (!reply || (reply.isError !== undefined && reply.isError !== false)) {
    return finish('pending', 'PROVIDER_ERROR', details);
  }
  const data = statusData(reply);
  if (!data || typeof data !== 'object' || Array.isArray(data) || !statuses.has(data.status)) {
    return finish('pending', 'STATUS_UNRECOGNIZED', details);
  }
  provider.status = data.status;
  provider.requestIdEchoed = Object.hasOwn(data, 'requestId');
  if (provider.requestIdEchoed && data.requestId !== binding.requestId) {
    return finish('refused', 'REQUEST_ID_MISMATCH', details);
  }
  if (conflicts(data, binding)) return finish('refused', 'PROVIDER_BINDING_MISMATCH', details);
  if (data.txHash != null) {
    if (typeof data.txHash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(data.txHash)) {
      return finish('refused', 'INVALID_TRANSACTION_REFERENCE', details);
    }
    details.transactionId = data.txHash.toLowerCase();
  }
  if (provider.status !== 'completed') {
    const terminal = ['failed', 'reverted', 'rejected'].includes(provider.status);
    return finish(terminal ? 'refused' : 'pending', 'PROVIDER_' + provider.status.toUpperCase(), details);
  }
  if (!details.transactionId) return finish('pending', 'TRANSACTION_REFERENCE_MISSING', details);

  let url;
  try {
    url = new URL(rpcUrl);
  } catch {
    return finish('refused', 'INVALID_RPC_URL', details);
  }
  const local = url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname);
  if ((!local && url.protocol !== 'https:') || url.username || url.password) {
    return finish('refused', 'INVALID_RPC_URL', details);
  }
  // The full endpoint can carry credentials. Name only the public default.
  details.rpc =
    url.href === BASE_SEPOLIA_RPC + '/' ? BASE_SEPOLIA_RPC : local ? 'operator-loopback' : 'operator-https';
  const expected = {
    chainId: BASE_SEPOLIA_CHAIN_ID,
    txHash: details.transactionId,
    token: binding.asset,
    from: binding.payer,
    to: binding.recipient,
    amountBaseUnits: binding.amount,
    minConfirmations: binding.minimumConfirmations,
  };
  try {
    const input = await collectRpcEvidence({ rpcUrl: url, expected });
    const receipt = verifyTransferEvidence(input);
    details.receipt = receipt;
    return finish(receipt.status === 'verified' ? 'observed' : receipt.status, receipt.code, details);
  } catch {
    return finish('pending', 'RPC_UNAVAILABLE', details);
  }
}
