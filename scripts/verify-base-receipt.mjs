#!/usr/bin/env node
/**
 * Read-only ERC-20 receipt evidence adapter. Node >= 20; no dependencies.
 * A verified result is a consistency check against supplied/RPC observations,
 * not an independent consensus proof, proof of address control, or delivery.
 */
import { open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Keccak-256 event identifier for Transfer(address,address,uint256), per ERC-20.
// This is a published interoperability constant; no hashing or key operations.
export const ERC20_TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
export const BASE_SEPOLIA_CHAIN_ID = '84532';
export const BASE_SEPOLIA_RPC = 'https://sepolia.base.org';
export const BASE_SEPOLIA_USDC = '0x036cbd53842c5426634e7929541ec2318f3dcf7e';
export const DEFAULT_MIN_CONFIRMATIONS = 2;

const UINT256_MAX = (1n << 256n) - 1n;
const ZERO_ADDRESS = `0x${'0'.repeat(40)}`;
const HEX_QUANTITY = /^0x(?:0|[1-9a-fA-F][0-9a-fA-F]{0,63})$/;
const DECIMAL = /^(?:0|[1-9][0-9]{0,77})$/;
const MAX_DOCUMENT_BYTES = 8 * 1024 * 1024;
const LIMITATIONS = Object.freeze([
  'RPC or fixture observations are trusted inputs; consensus and receipt inclusion are not independently verified.',
  'Confirmation counts are observed L2 block depth, not Ethereum L1 settlement or a guarantee against later reorganization.',
  'This checks one ERC-20 Transfer event from the exact expected contract; it does not inspect every economic effect of the transaction.',
  'A transfer does not prove service delivery, an invoice obligation, authorization policy, or who controls an address.',
  'An arbitrary configured contract may emit misleading events. The caller must approve the asset contract independently.',
]);

class EvidenceIssue extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function refuse(code, message) {
  throw new EvidenceIssue('refused', code, message);
}

function pending(code, message) {
  throw new EvidenceIssue('pending', code, message);
}

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    refuse('MALFORMED_EVIDENCE', `${label} must be an object.`);
  }
  return value;
}

function bytes(value, length, label) {
  if (typeof value !== 'string' || !new RegExp(`^0x[0-9a-fA-F]{${length * 2}}$`).test(value)) {
    refuse('MALFORMED_HEX', `${label} must be exactly ${length} bytes of 0x-prefixed hexadecimal.`);
  }
  return value.toLowerCase();
}

function address(value, label, nonzero = false) {
  const normalized = bytes(value, 20, label);
  if (nonzero && normalized === ZERO_ADDRESS) {
    refuse('INVALID_EXPECTATION', `${label} must be a nonzero address.`);
  }
  return normalized;
}

function quantity(value, label) {
  if (typeof value !== 'string' || !HEX_QUANTITY.test(value)) {
    refuse('MALFORMED_QUANTITY', `${label} must be a canonical JSON-RPC hex quantity.`);
  }
  return BigInt(value);
}

function integer(value, label, minimum = 0n) {
  let result;
  if (typeof value === 'number' && Number.isSafeInteger(value)) result = BigInt(value);
  else if (typeof value === 'bigint') result = value;
  else if (typeof value === 'string' && (DECIMAL.test(value) || HEX_QUANTITY.test(value)))
    result = BigInt(value);
  else refuse('INVALID_EXPECTATION', `${label} must be an exact integer, not a float or imprecise number.`);
  if (result < minimum || result > UINT256_MAX) {
    refuse('INVALID_EXPECTATION', `${label} is outside its permitted range.`);
  }
  return result;
}

function normalizeExpected(expected) {
  object(expected, 'expected');
  if (typeof expected.amountBaseUnits !== 'string' || !DECIMAL.test(expected.amountBaseUnits)) {
    refuse('INVALID_EXPECTATION', 'expected.amountBaseUnits must be a canonical decimal integer string.');
  }
  return {
    chainId: integer(expected.chainId, 'expected.chainId', 1n).toString(),
    token: address(expected.token, 'expected.token', true),
    from: address(expected.from, 'expected.from', true),
    to: address(expected.to, 'expected.to', true),
    amountBaseUnits: integer(expected.amountBaseUnits, 'expected.amountBaseUnits', 1n).toString(),
    txHash: bytes(expected.txHash, 32, 'expected.txHash'),
    minConfirmations: integer(
      expected.minConfirmations ?? DEFAULT_MIN_CONFIRMATIONS,
      'expected.minConfirmations',
      1n,
    ).toString(),
  };
}

function result(status, code, message, checks, expected, evidence) {
  return {
    schemaVersion: 'ground-truth.transfer-evidence.v1',
    status,
    code,
    message,
    checks,
    ...(expected ? { expected } : {}),
    ...(evidence ? { evidence } : {}),
    claims: {
      expectedTransferObserved: status === 'verified',
      independentlyVerifiedConsensus: false,
      serviceDeliveryProven: false,
      addressControlProven: false,
      authorizationPolicyProven: false,
    },
    limitations: [...LIMITATIONS],
  };
}

/**
 * Fail-closed consistency verifier for one explicitly expected ERC-20 transfer.
 * `block` must be the canonical block obtained by NUMBER, not by receipt hash.
 * Expected `from` is the token event sender; the transaction submitter can differ.
 * More than one Transfer event emitted by the expected token is ambiguous here.
 */
export function verifyTransferEvidence(input = {}) {
  const checks = [];
  let normalized;
  let evidence;
  const passed = (id, message) => checks.push({ id, status: 'passed', message });
  try {
    const { expected, receipt, transaction, block, headBlockNumber, chainId } = object(input, 'evidence');
    normalized = normalizeExpected(expected);
    passed(
      'expected-payment',
      'Explicit chain, contract, token sender, recipient, amount, transaction hash, and confirmation policy supplied.',
    );
    if (chainId == null) pending('CHAIN_UNRESOLVED', 'The RPC chain identity is unavailable.');
    const actualChain = quantity(chainId, 'chainId').toString();
    if (actualChain !== normalized.chainId)
      refuse('CHAIN_MISMATCH', 'Observed chain ID does not match the expected chain.');
    passed('chain', `Observed chain ID is ${actualChain}.`);

    if (receipt == null) pending('RECEIPT_PENDING', 'No mined transaction receipt is available.');
    object(receipt, 'receipt');
    if (bytes(receipt.transactionHash, 32, 'receipt.transactionHash') !== normalized.txHash) {
      refuse('RECEIPT_HASH_MISMATCH', 'Receipt transaction hash does not match the expected transaction.');
    }
    if (receipt.status == null)
      pending('RECEIPT_STATUS_UNRESOLVED', 'The receipt does not establish transaction success.');
    const receiptStatus = quantity(receipt.status, 'receipt.status');
    if (receiptStatus === 0n) refuse('TRANSACTION_FAILED', 'The receipt reports a failed transaction.');
    if (receiptStatus !== 1n) refuse('MALFORMED_STATUS', 'Receipt status must be 0x0 or 0x1.');
    passed('receipt-success', 'The expected transaction has a success receipt.');

    if (transaction == null) pending('TRANSACTION_UNRESOLVED', 'The transaction body is unavailable.');
    object(transaction, 'transaction');
    if (bytes(transaction.hash, 32, 'transaction.hash') !== normalized.txHash) {
      refuse('TRANSACTION_HASH_MISMATCH', 'Transaction body does not match the expected transaction hash.');
    }
    if (
      transaction.chainId != null &&
      quantity(transaction.chainId, 'transaction.chainId').toString() !== actualChain
    ) {
      refuse('TRANSACTION_CHAIN_MISMATCH', 'Transaction chain ID disagrees with the observed chain.');
    }
    const transactionSender = address(transaction.from, 'transaction.from');
    const transactionTarget = address(transaction.to, 'transaction.to');
    if (
      address(receipt.from, 'receipt.from') !== transactionSender ||
      address(receipt.to, 'receipt.to') !== transactionTarget
    ) {
      refuse(
        'TRANSACTION_PARTIES_MISMATCH',
        'Receipt and transaction disagree about submitter or transaction target.',
      );
    }
    const receiptBlockHash = bytes(receipt.blockHash, 32, 'receipt.blockHash');
    const receiptBlockNumber = quantity(receipt.blockNumber, 'receipt.blockNumber');
    const receiptTransactionIndex = quantity(receipt.transactionIndex, 'receipt.transactionIndex');
    if (
      transaction.blockHash == null ||
      transaction.blockNumber == null ||
      transaction.transactionIndex == null
    ) {
      pending('TRANSACTION_PENDING', 'The transaction body does not yet report mined block metadata.');
    }
    if (
      bytes(transaction.blockHash, 32, 'transaction.blockHash') !== receiptBlockHash ||
      quantity(transaction.blockNumber, 'transaction.blockNumber') !== receiptBlockNumber ||
      quantity(transaction.transactionIndex, 'transaction.transactionIndex') !== receiptTransactionIndex
    ) {
      refuse(
        'TRANSACTION_BLOCK_MISMATCH',
        'Receipt and transaction disagree about block or transaction position.',
      );
    }
    passed(
      'transaction-binding',
      'Receipt and transaction agree on transaction hash, parties, and mined block metadata.',
    );

    if (block == null)
      pending('CANONICAL_BLOCK_UNRESOLVED', 'The canonical block for the receipt height is unavailable.');
    object(block, 'block');
    if (
      bytes(block.hash, 32, 'block.hash') !== receiptBlockHash ||
      quantity(block.number, 'block.number') !== receiptBlockNumber
    ) {
      refuse(
        'NONCANONICAL_BLOCK',
        'The block currently returned for this height does not match the receipt. Recheck after resolving stale or reorganized data.',
      );
    }
    if (!Array.isArray(block.transactions))
      refuse('MALFORMED_BLOCK', 'block.transactions must be an array of transaction hashes.');
    if (
      receiptTransactionIndex >= BigInt(block.transactions.length) ||
      bytes(
        block.transactions[Number(receiptTransactionIndex)],
        32,
        'block transaction at receipt index',
      ) !== normalized.txHash
    ) {
      refuse(
        'BLOCK_TRANSACTION_MISMATCH',
        'Canonical block does not contain the expected transaction at the reported index.',
      );
    }
    for (const [i, hash] of block.transactions.entries()) {
      if (
        i !== Number(receiptTransactionIndex) &&
        bytes(hash, 32, 'block transaction hash') === normalized.txHash
      ) {
        refuse(
          'DUPLICATE_BLOCK_TRANSACTION',
          'The block reports the same transaction at multiple positions.',
        );
      }
    }
    passed(
      'canonical-block',
      'The block fetched at the receipt height matches the receipt and lists the transaction at its reported index.',
    );

    if (!Array.isArray(receipt.logs)) refuse('MALFORMED_LOGS', 'receipt.logs must be an array.');
    const tokenTransfers = [];
    const logIndices = new Set();
    let observedTransferFromOtherToken = false;
    for (const [index, rawLog] of receipt.logs.entries()) {
      const log = object(rawLog, `receipt.logs[${index}]`);
      const logAddress = address(log.address, `log ${index} address`);
      if (log.removed === true) refuse('REMOVED_LOG', 'The receipt contains a log marked removed.');
      if (log.removed !== false)
        refuse('MALFORMED_LOG', 'Every mined log must explicitly have removed=false.');
      if (!Array.isArray(log.topics) || log.topics.length > 4)
        refuse('MALFORMED_LOG', 'Log topics must be an array of at most four 32-byte values.');
      const topics = log.topics.map((topic, i) => bytes(topic, 32, `log ${index} topic ${i}`));
      if (typeof log.data !== 'string' || !/^0x(?:[0-9a-fA-F]{2})*$/.test(log.data)) {
        refuse('MALFORMED_LOG', 'Log data must contain a whole number of hex bytes.');
      }
      if (
        bytes(log.transactionHash, 32, `log ${index} transactionHash`) !== normalized.txHash ||
        bytes(log.blockHash, 32, `log ${index} blockHash`) !== receiptBlockHash ||
        quantity(log.blockNumber, `log ${index} blockNumber`) !== receiptBlockNumber ||
        quantity(log.transactionIndex, `log ${index} transactionIndex`) !== receiptTransactionIndex
      ) {
        refuse('LOG_BINDING_MISMATCH', 'A log is not bound to this receipt transaction and block.');
      }
      const logIndex = quantity(log.logIndex, `log ${index} logIndex`).toString();
      if (logIndices.has(logIndex))
        refuse('DUPLICATE_LOG_INDEX', 'The receipt repeats a log index; evidence is ambiguous.');
      logIndices.add(logIndex);
      if (topics[0] !== ERC20_TRANSFER_TOPIC) continue;
      if (logAddress !== normalized.token) {
        observedTransferFromOtherToken = true;
        continue;
      }
      if (topics.length !== 3 || !/^0x[0-9a-fA-F]{64}$/.test(log.data)) {
        refuse(
          'MALFORMED_TRANSFER_EVENT',
          'Expected token Transfer event must have three topics and exactly one uint256 data word.',
        );
      }
      if (!/^0x0{24}/.test(topics[1]) || !/^0x0{24}/.test(topics[2])) {
        refuse(
          'MALFORMED_TRANSFER_ADDRESS',
          'Transfer address topics must have zero-filled 12-byte ABI padding.',
        );
      }
      tokenTransfers.push({
        token: logAddress,
        from: `0x${topics[1].slice(-40)}`,
        to: `0x${topics[2].slice(-40)}`,
        amountBaseUnits: BigInt(log.data).toString(),
        logIndex,
      });
    }
    if (tokenTransfers.length === 0) {
      refuse(
        observedTransferFromOtherToken ? 'TOKEN_MISMATCH' : 'TRANSFER_NOT_FOUND',
        'No ERC-20 Transfer event was emitted by the exact expected token contract.',
      );
    }
    if (tokenTransfers.length !== 1) {
      refuse(
        'AMBIGUOUS_TRANSFER',
        'More than one Transfer event from the expected token is present; this single-transfer adapter refuses to select or sum them.',
      );
    }
    const transfer = tokenTransfers[0];
    if (transfer.from !== normalized.from)
      refuse('SENDER_MISMATCH', 'Token transfer sender differs from the expected sender.');
    if (transfer.to !== normalized.to)
      refuse('RECIPIENT_MISMATCH', 'Token transfer recipient differs from the expected recipient.');
    if (transfer.amountBaseUnits !== normalized.amountBaseUnits)
      refuse('AMOUNT_MISMATCH', 'Token transfer amount differs from the exact expected base-unit amount.');
    passed(
      'transfer-binding',
      'Exactly one expected-token Transfer event matches sender, recipient, and amount.',
    );

    if (headBlockNumber == null) pending('HEAD_UNRESOLVED', 'Current chain height is unavailable.');
    const head = quantity(headBlockNumber, 'headBlockNumber');
    if (head < receiptBlockNumber)
      pending('HEAD_BEHIND_RECEIPT', 'Observed head is older than the receipt block.');
    const confirmations = head - receiptBlockNumber + 1n;
    evidence = {
      chainId: actualChain,
      txHash: normalized.txHash,
      blockHash: receiptBlockHash,
      blockNumber: receiptBlockNumber.toString(),
      transactionIndex: receiptTransactionIndex.toString(),
      observedHeadBlockNumber: head.toString(),
      confirmations: confirmations.toString(),
      transactionSender,
      transactionTarget,
      transfer,
    };
    if (confirmations < BigInt(normalized.minConfirmations)) {
      pending(
        'INSUFFICIENT_CONFIRMATIONS',
        `Observed ${confirmations} confirmations; policy requires ${normalized.minConfirmations}.`,
      );
    }
    passed(
      'confirmation-policy',
      `${confirmations} observed confirmations meet the required ${normalized.minConfirmations}.`,
    );
    return result(
      'verified',
      'TRANSFER_VERIFIED',
      'The supplied observations consistently show the explicitly expected token transfer at the required observed block depth.',
      checks,
      normalized,
      evidence,
    );
  } catch (error) {
    if (!(error instanceof EvidenceIssue)) throw error;
    checks.push({
      id: error.code.toLowerCase().replaceAll('_', '-'),
      status: error.status,
      message: error.message,
    });
    return result(error.status, error.code, error.message, checks, normalized, evidence);
  }
}

async function limitedJson(response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('RPC response body unavailable.');
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_DOCUMENT_BYTES) throw new Error('RPC response exceeds size limit.');
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function rpcReader(rpcUrl, fetchImpl) {
  const url = new URL(rpcUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('RPC URL must use HTTP(S) without embedded username or password.');
  }
  let nextId = 0;
  return async function rpc(method, params) {
    const id = ++nextId;
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error('RPC returned a non-success HTTP status.');
    const body = await limitedJson(response);
    if (
      !body ||
      body.jsonrpc !== '2.0' ||
      body.id !== id ||
      Object.hasOwn(body, 'error') ||
      !Object.hasOwn(body, 'result')
    ) {
      throw new Error('RPC response did not provide the requested result.');
    }
    return body.result;
  };
}

/** Public network reachability only. Never reads or selects an individual payment. */
export async function probeBaseSepolia() {
  const rpc = rpcReader(BASE_SEPOLIA_RPC, globalThis.fetch);
  const chainId = quantity(await rpc('eth_chainId', []), 'chainId').toString();
  if (chainId !== BASE_SEPOLIA_CHAIN_ID) refuse('CHAIN_MISMATCH', 'Unexpected RPC chain.');
  const block = object(await rpc('eth_getBlockByNumber', ['latest', false]), 'block');
  return {
    kind: 'network-probe',
    rpc: BASE_SEPOLIA_RPC,
    chainId,
    observedAt: new Date().toISOString(),
    blockNumber: quantity(block.number, 'block.number').toString(),
    blockHash: bytes(block.hash, 32, 'block.hash'),
    methods: ['eth_chainId', 'eth_getBlockByNumber'],
    scope:
      'Single provider observation of the latest L2 block. No payment, receipt, wallet, confirmation depth or consensus checked.',
  };
}

/** Read-only JSON-RPC adapter; no method capable of signing or submitting funds. */
export async function collectRpcEvidence({ rpcUrl, expected, fetchImpl = globalThis.fetch }) {
  const normalized = normalizeExpected(expected);
  const rpc = rpcReader(rpcUrl, fetchImpl);
  // Confirm the endpoint before looking up payment details on it.
  const chainId = await rpc('eth_chainId', []);
  if (quantity(chainId, 'RPC chainId').toString() !== normalized.chainId) {
    return {
      expected: normalized,
      chainId,
      receipt: null,
      transaction: null,
      block: null,
      headBlockNumber: null,
    };
  }
  const observations = await Promise.allSettled([
    rpc('eth_getTransactionReceipt', [normalized.txHash]),
    rpc('eth_getTransactionByHash', [normalized.txHash]),
    rpc('eth_blockNumber', []),
  ]);
  if (observations.some((entry) => entry.status === 'rejected'))
    throw new Error('One or more RPC observations are unavailable.');
  const [receipt, transaction, headBlockNumber] = observations.map((entry) => entry.value);
  let block = null;
  if (receipt?.blockNumber != null) {
    quantity(receipt.blockNumber, 'receipt.blockNumber');
    // Fetching by block HEIGHT is essential: fetching an old block by hash would
    // not establish that the node currently regards that block as canonical.
    block = await rpc('eth_getBlockByNumber', [receipt.blockNumber, false]);
  }
  return { expected: normalized, chainId, receipt, transaction, block, headBlockNumber };
}

const HELP = `Read-only ERC-20 transfer evidence verifier (Node >=20)

Public network check only (no payment):
  node scripts/verify-base-receipt.mjs --probe

Live RPC observation:
  node scripts/verify-base-receipt.mjs --rpc URL --tx 0xHASH --chain-id 84532 \\
    --token 0xTOKEN --from 0xSENDER --to 0xRECIPIENT \\
    --amount-base-units 1000000 --min-confirmations 2

RPC_URL may replace --rpc. Never supply a private key or seed phrase.

Offline replay:
  node scripts/verify-base-receipt.mjs --fixture path/to/evidence.json

The fixture contains { expected, receipt, transaction, block, headBlockNumber,
chainId }, exactly like the exported verifyTransferEvidence() argument. Payment
flags override fixture.expected. A fixture replay is never live-chain evidence.

Exit codes: 0 verified; 2 pending/unavailable; 1 refused; 64 invalid CLI usage.
Default minimum confirmations: 2 observed L2 blocks, NOT L1 finality.
`;

const EXPECTED_FLAGS = {
  '--tx': 'txHash',
  '--chain-id': 'chainId',
  '--token': 'token',
  '--from': 'from',
  '--to': 'to',
  '--amount-base-units': 'amountBaseUnits',
  '--min-confirmations': 'minConfirmations',
};

function parseArgs(args) {
  const options = {};
  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    if (flag === '--help' || flag === '-h') {
      options.help = true;
      continue;
    }
    if (!Object.hasOwn(EXPECTED_FLAGS, flag) && !['--rpc', '--fixture'].includes(flag))
      throw new Error('Unknown option. See --help.');
    if (Object.hasOwn(options, flag)) throw new Error(`Repeated option: ${flag}`);
    const value = args[++index];
    if (!value || value.startsWith('--')) throw new Error(`Missing value for ${flag}`);
    options[flag] = value;
  }
  if (options['--rpc'] && options['--fixture']) throw new Error('--rpc and --fixture cannot be combined.');
  return options;
}

export async function runCli(args = process.argv.slice(2), env = process.env) {
  if (args.length === 1 && args[0] === '--probe') {
    try {
      console.log(JSON.stringify(await probeBaseSepolia(), null, 2));
      return 0;
    } catch (error) {
      const refused = error instanceof EvidenceIssue;
      console.log(
        JSON.stringify({
          kind: 'network-probe',
          status: refused ? 'refused' : 'pending',
          code: refused ? error.code : 'RPC_UNAVAILABLE',
          observedAt: new Date().toISOString(),
        }),
      );
      return refused ? 1 : 2;
    }
  }
  let options;
  try {
    options = parseArgs(args);
    if (options.help) {
      console.log(HELP);
      return 0;
    }
    if (!options['--fixture'] && !(options['--rpc'] || env.RPC_URL))
      throw new Error('Provide --rpc, RPC_URL, or --fixture.');
  } catch (error) {
    console.error(JSON.stringify({ status: 'refused', code: 'CLI_USAGE', message: error.message }));
    return 64;
  }
  const mode = options['--fixture'] ? 'fixture-replay' : 'live-rpc-observation';
  let expected = {};
  let input;
  try {
    if (mode === 'fixture-replay') {
      const file = await open(resolve(options['--fixture']), 'r');
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size > MAX_DOCUMENT_BYTES) throw new Error('Invalid fixture file.');
        const buffer = Buffer.alloc(stat.size + 1);
        let offset = 0;
        while (offset < buffer.length) {
          const { bytesRead } = await file.read(buffer, offset, buffer.length - offset);
          if (!bytesRead) break;
          offset += bytesRead;
        }
        if (offset !== stat.size) throw new Error('Fixture size changed.');
        input = JSON.parse(buffer.toString('utf8', 0, offset));
      } finally {
        await file.close();
      }
      object(input, 'fixture');
      expected = { ...(input.expected ?? {}) };
    }
    for (const [flag, key] of Object.entries(EXPECTED_FLAGS)) {
      if (Object.hasOwn(options, flag)) expected[key] = options[flag];
    }
    const validation = verifyTransferEvidence({ expected });
    if (validation.code !== 'CHAIN_UNRESOLVED') {
      console.log(JSON.stringify({ ...validation, source: { mode, liveChainRead: false } }, null, 2));
      return 1;
    }
    if (mode === 'fixture-replay') input.expected = expected;
    else input = await collectRpcEvidence({ rpcUrl: options['--rpc'] || env.RPC_URL, expected });
    const output = verifyTransferEvidence(input);
    console.log(
      JSON.stringify(
        {
          ...output,
          source: {
            mode,
            liveChainRead: mode === 'live-rpc-observation',
            ...(mode === 'live-rpc-observation'
              ? { observedAt: new Date().toISOString() }
              : {
                  note: 'Offline consistency replay; the fixture does not authenticate a public-chain event.',
                }),
          },
        },
        null,
        2,
      ),
    );
    return output.status === 'verified' ? 0 : output.status === 'pending' ? 2 : 1;
  } catch (error) {
    const status =
      mode === 'live-rpc-observation' && !(error instanceof EvidenceIssue) ? 'pending' : 'refused';
    // Endpoint URLs may contain provider credentials. Do not print the endpoint,
    // request body, or transport exception, including in error cases.
    const output = result(
      status,
      error instanceof EvidenceIssue
        ? error.code
        : mode === 'fixture-replay'
          ? 'FIXTURE_UNREADABLE'
          : 'RPC_UNAVAILABLE',
      error instanceof EvidenceIssue
        ? error.message
        : mode === 'fixture-replay'
          ? 'Fixture could not be read as bounded JSON evidence.'
          : 'RPC evidence could not be collected completely. No payment is verified.',
      [],
      undefined,
      undefined,
    );
    console.log(
      JSON.stringify(
        {
          ...output,
          source: { mode, liveChainRead: false, rpcReadAttempted: mode === 'live-rpc-observation' },
        },
        null,
        2,
      ),
    );
    return status === 'pending' ? 2 : 1;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  process.exitCode = await runCli();
}
