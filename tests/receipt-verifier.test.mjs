import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  verifyTransferEvidence,
  collectRpcEvidence,
  BASE_SEPOLIA_USDC,
} from '../scripts/verify-base-receipt.mjs';

import {
  TX,
  OTHER_HASH,
  FROM,
  TO,
  OTHER,
  wordAddress,
  wordInteger,
  fixture,
  localRpc,
  mockRpc,
} from './receipt-fixture.mjs';

const script = fileURLToPath(new URL('../scripts/verify-base-receipt.mjs', import.meta.url));

function decision(mutator) {
  const input = fixture();
  mutator?.(input);
  return verifyTransferEvidence(input);
}

test('verified means one exact observed transfer, with deliberately limited claims', () => {
  const output = decision();
  assert.equal(output.status, 'verified');
  assert.equal(output.code, 'TRANSFER_VERIFIED');
  assert.equal(output.evidence.confirmations, '2');
  assert.deepEqual(output.evidence.transfer, {
    token: BASE_SEPOLIA_USDC,
    from: FROM,
    to: TO,
    amountBaseUnits: '1000000',
    logIndex: '0',
  });
  assert.equal(output.claims.expectedTransferObserved, true);
  for (const claim of [
    'independentlyVerifiedConsensus',
    'serviceDeliveryProven',
    'addressControlProven',
    'authorizationPolicyProven',
  ]) {
    assert.equal(output.claims[claim], false);
  }
  assert.equal(
    output.checks.every((check) => check.status === 'passed'),
    true,
  );
});

test('malformed top-level evidence fails closed without throwing', () => {
  for (const input of [null, [], 'not-evidence', 42, undefined, {}]) {
    const output = verifyTransferEvidence(input);
    assert.equal(output.status, 'refused');
    assert.equal(output.claims.expectedTransferObserved, false);
  }
});

test('hexadecimal letter case is normalized without pretending to check address ownership', () => {
  const output = decision((input) => {
    input.expected.token = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
    input.expected.txHash = `0x${'AB'.repeat(32)}`;
  });
  assert.equal(output.status, 'verified');
});

const mismatchCases = [
  [
    'duplicate transaction in canonical block',
    'DUPLICATE_BLOCK_TRANSACTION',
    (x) => {
      x.block.transactions.push(TX);
    },
  ],
  [
    'decimal height masquerading as hex quantity',
    'MALFORMED_QUANTITY',
    (x) => {
      x.headBlockNumber = '101';
    },
  ],
  [
    'oversized height beyond a uint256',
    'MALFORMED_QUANTITY',
    (x) => {
      x.headBlockNumber = '0x' + 'f'.repeat(65);
    },
  ],
  [
    'wrong observed chain',
    'CHAIN_MISMATCH',
    (x) => {
      x.chainId = '0x2105';
    },
  ],
  [
    'transaction chain contradicts RPC',
    'TRANSACTION_CHAIN_MISMATCH',
    (x) => {
      x.transaction.chainId = '0x2105';
    },
  ],
  [
    'lookalike token has same event',
    'TOKEN_MISMATCH',
    (x) => {
      x.receipt.logs[0].address = OTHER;
    },
  ],
  [
    'wrong sender',
    'SENDER_MISMATCH',
    (x) => {
      x.receipt.logs[0].topics[1] = wordAddress(OTHER);
    },
  ],
  [
    'wrong recipient',
    'RECIPIENT_MISMATCH',
    (x) => {
      x.receipt.logs[0].topics[2] = wordAddress(OTHER);
    },
  ],
  [
    'wrong amount by one base unit',
    'AMOUNT_MISMATCH',
    (x) => {
      x.receipt.logs[0].data = wordInteger('1000001');
    },
  ],
  [
    'failed receipt with apparent Transfer log',
    'TRANSACTION_FAILED',
    (x) => {
      x.receipt.status = '0x0';
    },
  ],
  [
    'unrecognized success-like status',
    'MALFORMED_STATUS',
    (x) => {
      x.receipt.status = '0x2';
    },
  ],
  [
    'wrong receipt transaction hash',
    'RECEIPT_HASH_MISMATCH',
    (x) => {
      x.receipt.transactionHash = OTHER_HASH;
    },
  ],
  [
    'wrong transaction body hash',
    'TRANSACTION_HASH_MISMATCH',
    (x) => {
      x.transaction.hash = OTHER_HASH;
    },
  ],
  [
    'different submitter across transaction and receipt',
    'TRANSACTION_PARTIES_MISMATCH',
    (x) => {
      x.receipt.from = OTHER;
    },
  ],
  [
    'different target across transaction and receipt',
    'TRANSACTION_PARTIES_MISMATCH',
    (x) => {
      x.receipt.to = OTHER;
    },
  ],
  [
    'transaction block hash inconsistent',
    'TRANSACTION_BLOCK_MISMATCH',
    (x) => {
      x.transaction.blockHash = OTHER_HASH;
    },
  ],
  [
    'transaction block number inconsistent',
    'TRANSACTION_BLOCK_MISMATCH',
    (x) => {
      x.transaction.blockNumber = '0x63';
    },
  ],
  [
    'transaction index inconsistent',
    'TRANSACTION_BLOCK_MISMATCH',
    (x) => {
      x.transaction.transactionIndex = '0x1';
    },
  ],
  [
    'receipt block no longer canonical',
    'NONCANONICAL_BLOCK',
    (x) => {
      x.block.hash = OTHER_HASH;
    },
  ],
  [
    'canonical block at wrong height',
    'NONCANONICAL_BLOCK',
    (x) => {
      x.block.number = '0x63';
    },
  ],
  [
    'canonical block lists a different transaction',
    'BLOCK_TRANSACTION_MISMATCH',
    (x) => {
      x.block.transactions = [OTHER_HASH];
    },
  ],
  [
    'canonical block lacks transaction index',
    'BLOCK_TRANSACTION_MISMATCH',
    (x) => {
      x.block.transactions = [];
    },
  ],
  [
    'no transfer log',
    'TRANSFER_NOT_FOUND',
    (x) => {
      x.receipt.logs = [];
    },
  ],
  [
    'wrong event topic',
    'TRANSFER_NOT_FOUND',
    (x) => {
      x.receipt.logs[0].topics[0] = OTHER_HASH;
    },
  ],
  [
    'removed log',
    'REMOVED_LOG',
    (x) => {
      x.receipt.logs[0].removed = true;
    },
  ],
  [
    'log for different transaction',
    'LOG_BINDING_MISMATCH',
    (x) => {
      x.receipt.logs[0].transactionHash = OTHER_HASH;
    },
  ],
  [
    'log for different block',
    'LOG_BINDING_MISMATCH',
    (x) => {
      x.receipt.logs[0].blockHash = OTHER_HASH;
    },
  ],
  [
    'log for different transaction index',
    'LOG_BINDING_MISMATCH',
    (x) => {
      x.receipt.logs[0].transactionIndex = '0x1';
    },
  ],
  [
    'malformed address hex',
    'MALFORMED_HEX',
    (x) => {
      x.receipt.logs[0].address = '0xnot-an-address';
    },
  ],
  [
    'noncanonical hex quantity',
    'MALFORMED_QUANTITY',
    (x) => {
      x.receipt.blockNumber = '0x064';
    },
  ],
  [
    'numeric receipt status instead of RPC hex',
    'MALFORMED_QUANTITY',
    (x) => {
      x.receipt.status = 1;
    },
  ],
  [
    'odd-length event data',
    'MALFORMED_LOG',
    (x) => {
      x.receipt.logs[0].data = '0x1';
    },
  ],
  [
    'too-short event data',
    'MALFORMED_TRANSFER_EVENT',
    (x) => {
      x.receipt.logs[0].data = '0x01';
    },
  ],
  [
    'extra Transfer topic',
    'MALFORMED_TRANSFER_EVENT',
    (x) => {
      x.receipt.logs[0].topics.push(OTHER_HASH);
    },
  ],
  [
    'nonzero ABI address padding',
    'MALFORMED_TRANSFER_ADDRESS',
    (x) => {
      x.receipt.logs[0].topics[1] = `0x1${'0'.repeat(23)}${FROM.slice(2)}`;
    },
  ],
  [
    'missing log removal state',
    'MALFORMED_LOG',
    (x) => {
      delete x.receipt.logs[0].removed;
    },
  ],
  [
    'missing logs array',
    'MALFORMED_LOGS',
    (x) => {
      delete x.receipt.logs;
    },
  ],
  [
    'duplicate log index',
    'DUPLICATE_LOG_INDEX',
    (x) => {
      x.receipt.logs.push(structuredClone(x.receipt.logs[0]));
    },
  ],
  [
    'duplicate matching event with different log index',
    'AMBIGUOUS_TRANSFER',
    (x) => {
      x.receipt.logs.push({ ...structuredClone(x.receipt.logs[0]), logIndex: '0x1' });
    },
  ],
  [
    'another expected-token transfer to another party',
    'AMBIGUOUS_TRANSFER',
    (x) => {
      const second = { ...structuredClone(x.receipt.logs[0]), logIndex: '0x1' };
      second.topics[2] = wordAddress(OTHER);
      x.receipt.logs.push(second);
    },
  ],
];

for (const [name, expectedCode, mutate] of mismatchCases) {
  test(`refuses ${name}`, () => {
    const output = decision(mutate);
    assert.equal(output.status, 'refused');
    assert.equal(output.code, expectedCode);
    assert.equal(output.claims.expectedTransferObserved, false);
  });
}

const pendingCases = [
  [
    'missing chain identity',
    'CHAIN_UNRESOLVED',
    (x) => {
      x.chainId = null;
    },
  ],
  [
    'missing receipt',
    'RECEIPT_PENDING',
    (x) => {
      x.receipt = null;
    },
  ],
  [
    'missing receipt success information',
    'RECEIPT_STATUS_UNRESOLVED',
    (x) => {
      x.receipt.status = null;
    },
  ],
  [
    'missing transaction',
    'TRANSACTION_UNRESOLVED',
    (x) => {
      x.transaction = null;
    },
  ],
  [
    'transaction has not been mined',
    'TRANSACTION_PENDING',
    (x) => {
      x.transaction.blockHash = null;
    },
  ],
  [
    'missing canonical block',
    'CANONICAL_BLOCK_UNRESOLVED',
    (x) => {
      x.block = null;
    },
  ],
  [
    'missing head',
    'HEAD_UNRESOLVED',
    (x) => {
      x.headBlockNumber = null;
    },
  ],
  [
    'head behind receipt',
    'HEAD_BEHIND_RECEIPT',
    (x) => {
      x.headBlockNumber = '0x63';
    },
  ],
  [
    'one fewer confirmation than policy',
    'INSUFFICIENT_CONFIRMATIONS',
    (x) => {
      x.headBlockNumber = '0x64';
    },
  ],
];

for (const [name, expectedCode, mutate] of pendingCases) {
  test(`keeps ${name} pending`, () => {
    const output = decision(mutate);
    assert.equal(output.status, 'pending');
    assert.equal(output.code, expectedCode);
    assert.equal(output.claims.expectedTransferObserved, false);
  });
}

test('one-confirmation policy is explicit and cannot be zero or fractional', () => {
  assert.equal(
    decision((x) => {
      x.headBlockNumber = '0x64';
      x.expected.minConfirmations = 1;
    }).status,
    'verified',
  );
  for (const invalid of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '0', '1.2']) {
    assert.equal(
      decision((x) => {
        x.expected.minConfirmations = invalid;
      }).status,
      'refused',
    );
  }
});

test('base-unit amount must be positive uint256 decimal text, with no floating-point coercion', () => {
  for (const invalid of [1_000_000, '01', '1e6', '1.0', '0x0f4240', '-1', '0', (1n << 256n).toString()]) {
    assert.equal(
      decision((x) => {
        x.expected.amountBaseUnits = invalid;
      }).status,
      'refused',
    );
  }
  const large = '900719925474099312345';
  const output = decision((x) => {
    x.expected.amountBaseUnits = large;
    x.receipt.logs[0].data = wordInteger(large);
  });
  assert.equal(output.status, 'verified');
  assert.equal(output.evidence.transfer.amountBaseUnits, large);
});

test('zero-address mint or burn expectations are not classified as payments', () => {
  for (const key of ['from', 'to', 'token']) {
    assert.equal(
      decision((x) => {
        x.expected[key] = `0x${'0'.repeat(40)}`;
      }).status,
      'refused',
    );
  }
});

test('token sender may differ from transaction submitter without implying human authorization', () => {
  const output = decision((x) => {
    x.transaction.from = OTHER;
    x.receipt.from = OTHER;
  });
  assert.equal(output.status, 'verified');
  assert.equal(output.evidence.transactionSender, OTHER);
  assert.equal(output.evidence.transfer.from, FROM);
  assert.equal(output.claims.authorizationPolicyProven, false);
});

test('well-formed unrelated events do not replace or obscure the expected token event', () => {
  const output = decision((x) => {
    x.receipt.logs.push({ ...structuredClone(x.receipt.logs[0]), address: OTHER, logIndex: '0x1' });
  });
  assert.equal(output.status, 'verified');
  assert.equal(output.evidence.transfer.token, BASE_SEPOLIA_USDC);
});

function cli(args, env = {}) {
  return new Promise((resolve, reject) => {
    const process = spawn(globalThis.process.execPath, [script, ...args], {
      env: { ...globalThis.process.env, RPC_URL: '', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    process.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    process.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    process.once('error', reject);
    process.once('close', (code) => resolve({ code, stdout, stderr }));
  });
}

test('fixture CLI differentiates offline replay and exits nonzero for pending/refused evidence', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'ground-truth-receipt-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'synthetic.json');
  writeFileSync(path, JSON.stringify(fixture()));
  const success = await cli(['--fixture', path]);
  assert.equal(success.code, 0);
  const output = JSON.parse(success.stdout);
  assert.equal(output.source.mode, 'fixture-replay');
  assert.equal(output.source.liveChainRead, false);
  assert.equal(output.status, 'verified');
  const pending = await cli(['--fixture', path, '--min-confirmations', '3']);
  assert.equal(pending.code, 2);
  assert.equal(JSON.parse(pending.stdout).code, 'INSUFFICIENT_CONFIRMATIONS');
  const refused = await cli(['--fixture', path, '--to', OTHER]);
  assert.equal(refused.code, 1);
  assert.equal(JSON.parse(refused.stdout).code, 'RECIPIENT_MISMATCH');
});

test('invalid CLI options and malformed fixture never report success', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'ground-truth-receipt-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'invalid.json');
  writeFileSync(path, '{invalid');
  assert.equal((await cli(['--fixture', path])).code, 1);
  assert.equal((await cli(['--unknown'])).code, 64);
  assert.equal((await cli(['--fixture', path, '--rpc', 'https://example.invalid'])).code, 64);
  assert.equal((await cli(['--tx', TX, '--tx', TX])).code, 64);
});

test('RPC adapter reads canonical block by number and only calls read methods', async (t) => {
  const input = fixture();
  const mock = await mockRpc(t, input);
  const observations = await collectRpcEvidence({ rpcUrl: mock.url, expected: input.expected });
  assert.equal(verifyTransferEvidence(observations).status, 'verified');
  assert.deepEqual(mock.calls.map((call) => call.method).sort(), [
    'eth_blockNumber',
    'eth_chainId',
    'eth_getBlockByNumber',
    'eth_getTransactionByHash',
    'eth_getTransactionReceipt',
  ]);
  assert.deepEqual(mock.calls.find((call) => call.method === 'eth_getBlockByNumber').params, [
    '0x64',
    false,
  ]);
});

test('RPC wrong-chain gate stops before fetching payment records', async (t) => {
  const mock = await localRpc(t, () => ({ result: '0x2105' }));
  const observations = await collectRpcEvidence({ rpcUrl: mock.url, expected: fixture().expected });
  assert.equal(verifyTransferEvidence(observations).code, 'CHAIN_MISMATCH');
  assert.deepEqual(
    mock.calls.map((call) => call.method),
    ['eth_chainId'],
  );
});

test('RPC CLI reports transport uncertainty as pending and does not leak provider URL credentials', async (t) => {
  const mock = await localRpc(t, () => ({ httpStatus: 503, body: { error: 'unavailable' } }));
  const expected = fixture().expected;
  const rpcUrl = `${mock.url}/secret-provider-key?key=do-not-print`;
  const response = await cli(
    [
      '--tx',
      expected.txHash,
      '--chain-id',
      expected.chainId,
      '--token',
      expected.token,
      '--from',
      expected.from,
      '--to',
      expected.to,
      '--amount-base-units',
      expected.amountBaseUnits,
    ],
    { RPC_URL: rpcUrl },
  );
  assert.equal(response.code, 2);
  assert.equal(JSON.parse(response.stdout).code, 'RPC_UNAVAILABLE');
  assert.doesNotMatch(`${response.stdout}${response.stderr}`, /do-not-print|secret-provider-key/);
});

test('RPC adapter rejects mismatched JSON-RPC request IDs', async (t) => {
  const mock = await localRpc(t, () => ({ body: { jsonrpc: '2.0', id: 999, result: '0x14a34' } }));
  await assert.rejects(
    collectRpcEvidence({ rpcUrl: mock.url, expected: fixture().expected }),
    /requested result/,
  );
});
