// An explicit, bilateral seller contract. No wallet client or payment middleware.
import { createHash, randomUUID } from 'node:crypto';
import { canonical, freeze } from '../dist/engine.mjs';

const records = new WeakMap();
const binding = (p) => canonical([p.mode, p.policy, p.request, p.recovery, p.transactionId]);
const identifier = (value) => typeof value === 'string' && /^[\w-]{1,80}$/.test(value);
const validTime = (value) =>
  typeof value === 'string' &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;

export function validateRecovery(record) {
  if (record === null) return null;
  const r = JSON.parse(canonical(record));
  if (
    Object.keys(r).sort().join(' ') !== 'expiresAt jobId kind resultUrl statusUrl' ||
    r.kind !== 'merchant-job-v1' ||
    !identifier(r.jobId) ||
    !validTime(r.expiresAt)
  )
    throw new Error('Invalid merchant job record');
  // These are deliberately public, non-capability URLs. Never persist arbitrary
  // URLs, signed links, query parameters or redirect targets in evidence.
  const { origin, protocol, hostname } = new URL(r.statusUrl);
  if (
    !(protocol === 'https:' || (protocol === 'http:' && hostname === '127.0.0.1')) ||
    r.statusUrl !== `${origin}/jobs/${r.jobId}/status` ||
    r.resultUrl !== `${origin}/jobs/${r.jobId}/result`
  )
    throw new Error('Unsupported merchant job URL');
  return freeze(r);
}

export function isRecoveryObservation(observation, purchase) {
  return records.has(observation) && records.get(observation) === binding(purchase);
}

async function read(url, signal) {
  const response = await fetch(url, {
    method: 'GET',
    redirect: 'manual',
    credentials: 'omit',
    cache: 'no-store',
    signal,
    headers: { Accept: 'application/json' },
  });
  if (
    response.status !== 200 ||
    !/^application\/json(?:;|$)/i.test(response.headers.get('content-type') ?? '')
  ) {
    await response.body?.cancel();
    if (response.status === 410) return { code: 'RECOVERY_EXPIRED' };
    if (response.status === 202) return { code: 'RECOVERY_PENDING' };
    return {
      code: response.status >= 500 || response.status === 404 ? 'RESULT_UNAVAILABLE' : 'RECOVERY_REFUSED',
    };
  }
  const parts = [];
  let size = 0;
  for await (const bytes of response.body) {
    size += bytes.length;
    if (size > 65536) throw new Error('Result too large');
    parts.push(bytes);
  }
  const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts)));
  return { value };
}

// merchantOrigin comes from trusted operator configuration, never from a reply.
// The host supplies an actual coordinator. Only the application receives content.
export async function recoverDelivery(coordinator, requestId, { merchantOrigin, clock = Date.now } = {}) {
  const purchase = coordinator.get(requestId);
  if (!purchase) return { ok: false, code: 'UNKNOWN_REQUEST' };
  const { mode, request, paymentStatus, transactionId } = purchase;
  const r = validateRecovery(purchase.recovery);
  const key = binding(purchase);
  const finish = (code, delivery, content) => {
    const obs = freeze({
      id: randomUUID(),
      requestId,
      code,
      observedAt: new Date(clock()).toISOString(),
      ...(delivery && { delivery }),
    });
    records.set(obs, key);
    const result = coordinator.recordDelivery(requestId, obs);
    return result.ok && delivery ? { ...result, content } : result;
  };
  if (!r) return finish('RECOVERY_UNSUPPORTED');
  if (!transactionId || paymentStatus !== (mode === 'synthetic' ? 'confirmed' : 'observed'))
    return finish('PAYMENT_UNCONFIRMED');
  const origin = new URL(r.statusUrl).origin;
  if (
    merchantOrigin !== origin ||
    (mode === 'synthetic' ? !origin.startsWith('http://127.0.0.1:') : !origin.startsWith('https://'))
  )
    return finish('RECOVERY_REFUSED');
  const expected = {
    requestId,
    intentId: request.intentId,
    resourceId: request.resourceId,
    transactionId,
    jobId: r.jobId,
  };
  const matches = (data) => data && Object.entries(expected).every(([k, v]) => data[k] === v);
  const expired = () => clock() >= Date.parse(r.expiresAt);
  const signal = AbortSignal.timeout(8000);
  for (const url of [r.statusUrl, r.resultUrl]) {
    if (expired()) return finish('RECOVERY_EXPIRED');
    let reply;
    try {
      reply = await read(url, signal);
    } catch {
      return finish('RESULT_UNAVAILABLE');
    }
    if (expired()) return finish('RECOVERY_EXPIRED');
    if (reply.code) return finish(reply.code);
    const data = reply.value;
    if (!matches(data)) return finish('RECOVERY_MISMATCH');
    if (url === r.statusUrl) {
      if (data.status === 'pending') return finish('RECOVERY_PENDING');
      if (data.status !== 'ready' || data.resultUrl !== r.resultUrl) return finish('RECOVERY_MISMATCH');
      continue;
    }
    if (!identifier(data.deliveryId) || typeof data.content !== 'string' || !data.content.trim())
      return finish('RECOVERY_MISMATCH');
    const sha256 = createHash('sha256').update(data.content).digest('hex');
    return finish(
      'RECOVERED',
      {
        requestId,
        intentId: request.intentId,
        resourceId: request.resourceId,
        deliveryId: data.deliveryId,
        sha256,
      },
      data.content,
    );
  }
}
