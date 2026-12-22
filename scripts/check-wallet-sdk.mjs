/** Optional interoperability check. Run with @modelcontextprotocol/sdk 1.32.3. */
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { observeOriginal } from '../lib/coinbase.mjs';
import { request, policy } from '../tests/receipt-fixture.mjs';

const client = new Client({ name: 'paylatch', version: '1' });
const server = new Server({ name: 'mock', version: '1' }, { capabilities: { tools: {} } });
const [left, right] = InMemoryTransport.createLinkedPair();
const calls = [];
server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  calls.push(params);
  const data = { status: 'signed', requestId: params.arguments.requestId };
  return { structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data) }] };
});
try {
  await server.connect(right);
  await client.connect(left);
  const result = await observeOriginal({ client, mode: 'approval', request, policy });
  assert.deepEqual(calls, [{ name: 'get_request_status', arguments: { requestId: request.requestId } }]);
  assert.equal(result.status, 'pending');
  assert.equal(result.code, 'PROVIDER_SIGNED');
  console.log(
    'PASS. MCP SDK client + in-memory test server. One original status lookup, signed stayed pending. No Coinbase or RPC connection.',
  );
} finally {
  await client.close();
  await server.close();
}
