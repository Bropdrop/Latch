/** Explicitly synthetic fixtures; never calls a wallet or provider. */
import {
  MAX_EVENTS,
  applyEvent,
  budgetAt,
  canonical,
  clone,
  createSession,
  exportBundle as coreExport,
  freeze,
  getView as coreView,
  verifyBundle as coreVerify,
} from './engine.mjs';

export const DEMO_POLICY = freeze({
  id: 'demo-policy-v1',
  allowedChain: 'eip155:84532',
  allowedAsset: 'demo:usdc',
  allowedRecipient: 'demo:merchant:weather-api',
  allowedPayer: 'demo:buyer:team',
  allowedResource: 'demo:resource:weather-report',
  perPaymentLimit: '12000000',
  budgetLimit: '20000000',
  expiresAt: '2026-12-24T00:00:00.000Z',
  minimumConfirmations: 2,
  rollingWindowMs: 86_400_000,
});
export const STARTED_AT = '2026-12-22T14:00:00.000Z';
const at = (n) => new Date(Date.parse(STARTED_AT) + n * 60_000).toISOString();
const metadata = [
  {
    id: 'late-settlement',
    title: 'Timeout, then late settlement',
    summary: 'A lost response leaves money reserved until the original payment is recovered.',
    tags: ['Uncertainty', 'Recovery'],
  },
  {
    id: 'missing-content',
    title: 'Paid, but no response',
    summary: 'A confirmed payment and a delivered result remain separate facts.',
    tags: ['Delivery', 'Evidence'],
  },
  {
    id: 'job-recovery',
    title: 'Recover a lost result',
    summary: 'A participating seller returns the result of the original job without a new purchase.',
    tags: ['Delivery', 'Recovery'],
  },
  {
    id: 'wrong-recipient',
    title: 'Evidence belongs to another recipient',
    summary: 'A plausible-looking receipt is refused when its recipient does not match.',
    tags: ['Exact binding', 'Refusal'],
  },
  {
    id: 'duplicate-callback',
    title: 'The same callback arrives twice',
    summary: 'Repeated callbacks and matching receipt observations cannot charge the budget twice.',
    tags: ['Deduplication', 'Replay'],
  },
  {
    id: 'refund-lifecycle',
    title: 'Partial and full refund lifecycle',
    summary:
      'Requested refunds become returned funds only after matching evidence; budget spend stays gross.',
    tags: ['Refunds', 'Budget'],
  },
  {
    id: 'policy-refusal',
    title: 'The request exceeds its authority',
    summary: 'An amount above the approved ceiling is refused before any payment submission.',
    tags: ['Authorization', 'Refusal'],
  },
  {
    id: 'clean-success',
    title: 'A complete purchase',
    summary:
      'Exact authorization, matching payment evidence and matching delivery evidence form a complete record.',
    tags: ['Happy path', 'Evidence'],
  },
];
export const SCENARIOS = freeze(metadata);
const definitions = new Map();
for (const meta of metadata) {
  const request = {
    intentId: `demo-intent:${meta.id}`,
    requestId: `demo-request:${meta.id}`,
    chain: DEMO_POLICY.allowedChain,
    asset: DEMO_POLICY.allowedAsset,
    payer: DEMO_POLICY.allowedPayer,
    recipient: DEMO_POLICY.allowedRecipient,
    amount: meta.id === 'policy-refusal' ? '15000000' : '10000000',
    resourceId: DEMO_POLICY.allowedResource,
    purpose: 'Purchase one synthetic weather report',
  };
  const steps = [];
  const step = (type, label, rest = {}) => {
    const i = steps.length;
    const event = { id: `demo:${meta.id}:step:${i}`, type, at: at(i), ...rest };
    steps.push({ label, event });
    return event;
  };
  const payment = (overrides = {}) => ({
    kind: 'synthetic-payment-receipt',
    synthetic: true,
    success: true,
    requestId: request.requestId,
    intentId: request.intentId,
    chain: request.chain,
    asset: request.asset,
    sender: request.payer,
    recipient: request.recipient,
    amount: request.amount,
    transactionId: `demo-payment:${meta.id}`,
    confirmations: 2,
    ...overrides,
  });
  const confirm = () =>
    step('payment.confirmed', 'Observe matching payment evidence', {
      requestId: request.requestId,
      evidence: payment(),
    });
  const recover = () =>
    step('payment.recovery_requested', 'Recover the original request', { requestId: request.requestId });
  const deliver = () =>
    step(
      'content.received',
      meta.id === 'job-recovery' ? 'Fetch the purchased result' : 'Receive the matching result',
      {
        requestId: request.requestId,
        evidence: {
          kind: 'synthetic-delivery-receipt',
          synthetic: true,
          requestId: request.requestId,
          intentId: request.intentId,
          resourceId: request.resourceId,
          deliveryId: `demo-delivery:${meta.id}`,
          status: 'delivered',
          resultSummary:
            'Synthetic weather report received. This is demonstration data, not a real forecast.',
        },
      },
    );
  step('purchase.requested', 'Authorize the exact purchase', {
    request: clone(request),
    policyId: DEMO_POLICY.id,
  });
  if (meta.id === 'late-settlement') {
    step('payment.timed_out', 'Simulate a timeout', { requestId: request.requestId });
    recover();
    confirm();
    deliver();
  } else if (meta.id === 'missing-content') {
    confirm();
    recover();
  } else if (meta.id === 'job-recovery') {
    confirm();
    step('payment.recovery_requested', 'Check the original seller job', { requestId: request.requestId });
    deliver();
  } else if (meta.id === 'wrong-recipient') {
    step('payment.confirmed', 'Present a receipt for the wrong recipient', {
      requestId: request.requestId,
      evidence: payment({ recipient: 'demo:merchant:someone-else' }),
    });
    recover();
    confirm();
    deliver();
  } else if (meta.id === 'duplicate-callback') {
    const first = confirm();
    steps.push({ label: 'Replay the identical callback', event: clone(first) });
    confirm();
    deliver();
  } else if (meta.id === 'refund-lifecycle') {
    confirm();
    for (const [name, value] of [
      ['partial', '4000000'],
      ['remainder', '6000000'],
    ]) {
      const refundId = `demo-refund:${name}`;
      step('refund.requested', `Request the ${name === 'partial' ? '4' : '6'} USDC refund`, {
        requestId: request.requestId,
        refundId,
        amount: value,
      });
      step('refund.confirmed', `Confirm the ${name === 'partial' ? 'partial' : 'remaining'} refund`, {
        requestId: request.requestId,
        refundId,
        evidence: {
          kind: 'synthetic-refund-receipt',
          synthetic: true,
          success: true,
          requestId: request.requestId,
          intentId: request.intentId,
          chain: request.chain,
          asset: request.asset,
          sender: request.recipient,
          recipient: request.payer,
          amount: value,
          transactionId: `demo-refund-payment:${name}`,
          originalTransactionId: `demo-payment:${meta.id}`,
          confirmations: 2,
        },
      });
    }
  } else if (meta.id === 'clean-success') {
    confirm();
    deliver();
  }
  definitions.set(meta.id, freeze({ ...meta, request, steps }));
}
function definition(id) {
  const d = definitions.get(id);
  if (!d) throw new Error(`Unknown scenario: ${id}`);
  return d;
}
function attach(state, id, stepIndex, retryCount = 0) {
  return freeze({ ...state, scenario: { id, stepIndex, retryCount } });
}
function retryEvent(state, d, n) {
  return {
    id: `demo-retry:${d.id}:${n}`,
    type: 'purchase.requested',
    at: new Date(Date.parse(state.now) + 1).toISOString(),
    policyId: DEMO_POLICY.id,
    request: { ...clone(d.request), requestId: `${d.request.requestId}:replacement:${n}` },
  };
}
export function newScenario(id = SCENARIOS[0].id) {
  const d = definition(id);
  const initial = createSession({ policy: DEMO_POLICY, startedAt: STARTED_AT });
  return attach(applyEvent(initial, d.steps[0].event).state, id, 1);
}
export function advanceScenario(state) {
  const s = state.scenario,
    d = definition(s.id);
  if (s.stepIndex >= d.steps.length)
    return {
      state,
      result: {
        ok: false,
        code: 'SCENARIO_COMPLETE',
        message: 'This synthetic scenario has no further fixture events.',
      },
    };
  const applied = applyEvent(state, d.steps[s.stepIndex].event);
  if (applied.result.code === 'EVENT_LIMIT') return applied;
  return { state: attach(applied.state, s.id, s.stepIndex + 1, s.retryCount), result: applied.result };
}
export function attemptRetry(state) {
  const s = state.scenario,
    d = definition(s.id);
  if (state.journal.length + d.steps.length - s.stepIndex >= MAX_EVENTS)
    return {
      state,
      result: {
        ok: false,
        code: 'EVENT_LIMIT',
        message: 'Remaining journal space is reserved for the original purchase.',
      },
    };
  const applied = applyEvent(state, retryEvent(state, d, s.retryCount + 1));
  if (applied.result.code === 'EVENT_LIMIT') return applied;
  return { state: attach(applied.state, s.id, s.stepIndex, s.retryCount + 1), result: applied.result };
}
export function getView(state) {
  const s = state.scenario,
    d = definition(s.id);
  return {
    ...coreView(state),
    scenarioId: d.id,
    title: d.title,
    summary: d.summary,
    stepIndex: s.stepIndex,
    stepCount: d.steps.length,
    canAdvance: s.stepIndex < d.steps.length,
    nextStepLabel: d.steps[s.stepIndex]?.label || 'Scenario complete',
  };
}
export function exportBundle(state) {
  return { ...coreExport(state), scenario: clone(state.scenario) };
}
export function verifyBundle(bundle) {
  try {
    // Copying through canonical() rejects non-JSON values and unsafe object keys.
    const b = clone(bundle),
      { scenario, ...core } = b;
    if (!scenario || Object.keys(scenario).sort().join(',') !== 'id,retryCount,stepIndex')
      throw new Error('Invalid scenario metadata.');
    const d = definition(scenario.id);
    if (
      !Number.isSafeInteger(scenario.stepIndex) ||
      scenario.stepIndex < 1 ||
      scenario.stepIndex > d.steps.length ||
      !Number.isSafeInteger(scenario.retryCount) ||
      scenario.retryCount < 0
    )
      throw new Error('Scenario counters are invalid.');
    if (canonical(core.initial) !== canonical({ policy: DEMO_POLICY, startedAt: STARTED_AT }))
      throw new Error('The initial policy differs from this known synthetic fixture.');
    if (scenario.retryCount + d.steps.length > MAX_EVENTS)
      throw new Error('Too many probes to finish this scenario.');
    const verified = coreVerify(core);
    if (!verified.ok) return verified;
    let replay = createSession(core.initial),
      cursor = 0,
      retries = 0;
    for (const event of core.events) {
      if (cursor < d.steps.length && canonical(event) === canonical(d.steps[cursor].event)) cursor += 1;
      else if (cursor > 0 && canonical(event) === canonical(retryEvent(replay, d, retries + 1)))
        retries += 1;
      else
        throw new Error(
          'Journal does not match the selected synthetic scenario and its permitted retry probes.',
        );
      replay = applyEvent(replay, event).state;
    }
    if (cursor !== scenario.stepIndex || retries !== scenario.retryCount)
      throw new Error('Scenario position does not match its replay journal.');
    const state = attach(verified.state, d.id, cursor, retries);
    return { ok: true, errors: [], state, view: getView(state) };
  } catch (error) {
    return { ok: false, errors: [`INVALID_SCENARIO_BUNDLE: ${error.message}`] };
  }
}
export { budgetAt };
