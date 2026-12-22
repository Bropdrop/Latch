const $ = (id) => document.getElementById(id);
const escapeText = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character],
  );
const humanize = (value) => {
  const text = String(value ?? 'Not available').replace(/[_.-]/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
};
const formatAmount = (value, decimals = 6) => {
  try {
    const number = BigInt(value ?? '0');
    const scale = 10n ** BigInt(decimals);
    const negative = number < 0n;
    const absolute = negative ? -number : number;
    const whole = (absolute / scale).toString();
    const fraction = (absolute % scale).toString().padStart(decimals, '0');
    const significant = fraction.replace(/0+$/, '').padEnd(2, '0');
    return `${negative ? '−' : ''}${BigInt(whole).toLocaleString('en-US')}.${significant}`;
  } catch {
    return '—';
  }
};
const statusTone = (value) => {
  const status = String(value ?? '').toLowerCase();
  if (/^not-|^none$/.test(status)) return 'neutral';
  if (/refus|reject|fail|invalid|denied|blocked/.test(status)) return 'negative';
  if (/uncertain|pending|held|partial|await|requested|missing|unknown|reserved/.test(status))
    return 'warning';
  if (/approved|settled|delivered|complete|confirmed|succeeded|accepted|received/.test(status))
    return 'positive';
  return 'neutral';
};

const icon = (name) =>
  `<svg class="icon" aria-hidden="true"><use href="./assets/icons.svg#${name}"></use></svg>`;
function icons() {
  for (const el of document.querySelectorAll('[data-icon]')) el.outerHTML = icon(el.dataset.icon);
}
const titles = {
  AUTHORIZED_AND_RESERVED: 'Purchase authorized',
  INTENT_ALREADY_EXISTS: 'Second purchase blocked',
  PAYMENT_CONFIRMED: 'Payment confirmed',
  SETTLEMENT_UNCERTAIN: 'Response timed out',
  RECOVERY_REQUESTED: 'Recovery requested',
  CONTENT_RECEIVED: 'Weather report received',
  REFUND_REQUESTED: 'Refund requested',
  REFUND_CONFIRMED: 'Refund confirmed',
  DUPLICATE_EVENT: 'Duplicate ignored',
  SETTLEMENT_ALREADY_RECORDED: 'Payment already recorded',
  EVIDENCE_MISMATCH: 'Receipt refused',
  POLICY_REFUSED: 'Purchase refused',
};
let api;
let currentState;
let runTimer = null;
let importedVerifiedState = null;
let lastAnnouncement = '';
let activeTab = 'lab';

function announce(message) {
  if (message && message !== lastAnnouncement) {
    $('announcer').textContent = message;
    lastAnnouncement = message;
  }
}

function selectTab(name, updateHash = true) {
  const validName = ['lab', 'evidence', 'notes'].includes(name) ? name : 'lab';
  if (validName !== 'lab' && runTimer !== null) {
    stopRun();
    render();
  }
  activeTab = validName;
  document.title = 'PayLatch · ' + $('tab-' + activeTab).textContent;
  if (updateHash) window.scrollTo(0, 0);
  document.querySelectorAll('[data-tab]').forEach((button) => {
    const selected = button.dataset.tab === validName;
    button.classList.toggle('active', selected);
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
  });
  for (const tab of ['lab', 'evidence', 'notes']) $(`panel-${tab}`).hidden = tab !== validName;
  if (updateHash && location.hash !== `#${validName}`) history.replaceState(null, '', `#${validName}`);
}

function stopRun() {
  if (runTimer !== null) clearTimeout(runTimer);
  runTimer = null;
}

function showFeedback(result) {
  const panel = $('action-feedback');
  panel.hidden = result.ok;
  let message = result.message;
  if (result.code === 'INTENT_ALREADY_EXISTS') {
    const view = api.getView(currentState);
    const next = {
      reserved: 'Check the original request.',
      uncertain:
        formatAmount(view.budget.reserved) + ' USDC stays reserved until the original payment is resolved.',
      confirmed: 'The original payment is already confirmed.',
      'not-submitted': 'The original request was refused.',
    };
    message = 'A second purchase is blocked. ' + next[view.paymentStatus];
  }
  if (!result.ok) panel.innerHTML = icon('shield-x') + '<span>' + escapeText(message) + '</span>';
  announce(message);
}

function menu(open) {
  $('scenario-list').hidden = !open;
  $('selector').setAttribute('aria-expanded', String(open));
  if (open) {
    const selected = $('scenario-list').querySelector('[aria-pressed=true]');
    selected?.focus({ preventScroll: true });
    selected?.scrollIntoView({ block: 'nearest' });
  }
}

function renderScenarioList() {
  const list = $('scenario-list');
  list.innerHTML = api.SCENARIOS.map(
    (scenario) => `
    <button type="button" data-scenario="${escapeText(scenario.id)}" aria-pressed="false">
      <span><strong>${escapeText(scenario.title)}</strong><span>${escapeText(scenario.summary)}</span></span>${icon('check')}
    </button>`,
  ).join('');
  $('selector').onclick = () => menu(list.hidden);
  list.onclick = (event) => {
    const id = event.target.closest('[data-scenario]')?.dataset.scenario;
    if (id) {
      menu(false);
      setScenario(id);
      $('selector').focus();
    }
  };
  const picker = document.querySelector('.scenario-picker');
  picker.onkeydown = (e) => {
    if (e.key === 'Escape') {
      menu(false);
      $('selector').focus();
    }
    if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
      e.preventDefault();
      if (list.hidden) return menu(true);
      const options = [...list.children];
      options[
        (options.indexOf(document.activeElement) + (e.key === 'ArrowUp' ? -1 : 1) + options.length) %
          options.length
      ].focus();
    }
  };
  for (const type of ['pointerdown', 'focusin'])
    document.addEventListener(type, (e) => {
      if (!picker.contains(e.target)) menu(false);
    });
}

function setScenario(id) {
  stopRun();
  currentState = api.newScenario(id);
  $('action-feedback').hidden = true;
  render();
  announce(`Loaded scenario: ${api.getView(currentState).title}.`);
}

function getEventTime(at) {
  if (at === undefined || at === null) return '';
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return String(at);
  return `${date.toISOString().slice(11, 19)} UTC`;
}

function render() {
  const view = api.getView(currentState);
  const scenarioIndex = api.SCENARIOS.findIndex((item) => item.id === view.scenarioId);
  $('scenario-kicker').textContent =
    `Scenario ${String(scenarioIndex + 1).padStart(2, '0')} / ${String(api.SCENARIOS.length).padStart(2, '0')}`;
  $('scenario-title').textContent = view.title;
  $('selector').title = view.summary;
  document.querySelectorAll('[data-scenario]').forEach((button) => {
    const selected = button.dataset.scenario === view.scenarioId;
    button.classList.toggle('active', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
  document.querySelector('.stage').classList.toggle('running', runTimer !== null);
  $('step-counter').textContent = `Event ${view.stepIndex} of ${view.stepCount}`;
  $('step-progress').innerHTML = Array.from(
    { length: view.stepCount },
    (_, i) => `<i class="${i < view.stepIndex ? 'done' : ''}"></i>`,
  ).join('');
  const running = runTimer !== null;
  $('step-button').disabled = !view.canAdvance || running;
  $('run-button').classList.toggle('replay', !view.canAdvance && !running);
  $('run-button').innerHTML = running
    ? icon('pause') + 'Pause'
    : view.canAdvance
      ? icon('play') + 'Run scenario'
      : icon('rotate-ccw') + 'Run again';
  $('run-button').disabled = false;
  $('reset-button').disabled = false;
  $('retry-button').disabled = running;
  $('export-run').disabled = false;
  const statuses = {
    authorization: view.authorizationStatus,
    payment: view.paymentStatus,
    delivery: view.deliveryStatus,
  };
  for (const [name, value] of Object.entries(statuses)) {
    const tone =
      name === 'delivery' && value === 'not-received' && view.paymentStatus === 'confirmed'
        ? 'warning'
        : statusTone(value);
    $(name + '-card').dataset.tone = tone;
    $(name + '-state').innerHTML =
      icon(
        { neutral: 'circle-dashed', positive: 'circle-check', negative: 'circle-x', warning: 'clock-3' }[
          tone
        ],
      ) + escapeText(value === 'not-received' ? 'Not received' : humanize(value));
  }
  $('refund-state').textContent = humanize(view.refundStatus);
  $('refund-note').hidden = view.refundStatus === 'none';
  $('first-link').classList.toggle('lit', view.authorizationStatus === 'approved');
  $('last-link').classList.toggle('lit', view.paymentStatus === 'confirmed');
  $('amount').textContent = formatAmount(view.request.amount) + ' USDC';
  $('mobile-amount').textContent = $('amount').textContent + ' · Weather report';
  const budget = view.budget;
  $('budget-limit').textContent = `${formatAmount(budget.limit)} limit`;
  $('budget-available').textContent = formatAmount(budget.remaining);
  $('balance').textContent = formatAmount(budget.remaining);
  $('budget-held').textContent = formatAmount(budget.reserved);
  $('budget-settled').textContent = formatAmount(budget.spent);
  $('budget-refunded').textContent = `${formatAmount(budget.refunded)} USDC`;
  for (const [key, value] of Object.entries({
    free: budget.remaining,
    hold: budget.reserved,
    spent: budget.spent,
  }))
    $(key).style.flex = value;
  $('next-event-label').innerHTML = view.canAdvance
    ? `<span>Next</span> ${escapeText(view.nextStepLabel)}`
    : 'Scenario complete';
  $('timeline').innerHTML = view.timeline
    .toReversed()
    .map((event) => {
      const tone = event.accepted
        ? event.code === 'SETTLEMENT_UNCERTAIN'
          ? 'warning'
          : 'positive'
        : 'negative';
      const symbol = { positive: 'check', warning: 'clock-3', negative: 'circle-slash-2' }[tone];
      return `<li data-tone="${tone}">
      <span class="marker">${icon(symbol)}</span>
      <details><summary>${escapeText(titles[event.code] || humanize(event.type))}
        <time>${escapeText(getEventTime(event.at))}</time>${icon('chevron-down')}</summary>
        <code>${escapeText(event.code)}</code>
      </details>
      <p>${escapeText(event.code === 'INTENT_ALREADY_EXISTS' ? 'The existing intent already has a request. No new charge was authorized.' : event.message)}</p>
    </li>`;
    })
    .join('');
  $('timeline').scrollTop = 0;
  $('checks').innerHTML = view.checks
    .map(
      (check) => `
    <li><span class="check-symbol ${escapeText(check.status)}" aria-label="${escapeText(check.status)}">${check.status === 'pass' ? '✓' : check.status === 'fail' ? '×' : '·'}</span><div><strong>${escapeText(check.label)}</strong><p>${escapeText(check.detail)}</p></div></li>`,
    )
    .join('');
  const request = view.request || {};
  const policy = view.policy || {};
  const details = [
    ['Intent', request.intentId],
    ['Original request', request.requestId],
    ['Chain', request.chain],
    ['Asset', request.asset],
    ['Payer', request.payer],
    ['Recipient', request.recipient],
    ['Resource', request.resourceId],
    ['Transaction', view.transactionId ?? 'No transfer recorded'],
    ['Requested amount', `${formatAmount(request.amount, budget.decimals)} ${budget.symbol}`],
    ['Policy', policy.id],
    ['Per-payment ceiling', `${formatAmount(policy.perPaymentLimit, budget.decimals)} ${budget.symbol}`],
    ['Policy expiry', policy.expiresAt],
  ];
  $('request-details').innerHTML = details
    .filter(([, value]) => value !== undefined)
    .map(([label, value]) => `<dt>${escapeText(label)}</dt><dd>${escapeText(value)}</dd>`)
    .join('');
}

function step() {
  const output = api.advanceScenario(currentState);
  currentState = output.state;
  render();
  showFeedback(output.result);
}

function toggleRun() {
  if (runTimer !== null) {
    stopRun();
    render();
    announce('Scenario paused.');
    return;
  }
  if (!api.getView(currentState).canAdvance) setScenario(api.getView(currentState).scenarioId);
  const delay = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 250 : 800;
  const tick = () => {
    if (!api.getView(currentState).canAdvance) {
      stopRun();
      render();
      announce('Scenario complete.');
      return;
    }
    const output = api.advanceScenario(currentState);
    currentState = output.state;
    showFeedback(output.result);
    if (api.getView(currentState).canAdvance) runTimer = setTimeout(tick, delay);
    else stopRun();
    render();
  };
  runTimer = setTimeout(tick, 160);
  render();
}

function downloadJSON(data, filename) {
  const blob = new Blob([typeof data === 'string' ? data : JSON.stringify(data, null, 2)], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function resetVerification() {
  importedVerifiedState = null;
  $('verification-title').textContent = 'Ready to inspect';
  $('verification-copy').textContent = 'The current editor contents have not been verified.';
  $('verification-icon').className = 'square';
  $('verification-icon').innerHTML = icon('receipt-text');
  $('verification-errors').hidden = true;
  $('verification-errors').replaceChildren();
  $('verification-meta').replaceChildren();
  $('load-verified').disabled = true;
  const length = new TextEncoder().encode($('evidence-json').value).length;
  $('editor-size').textContent = length
    ? `${length.toLocaleString()} bytes · Unverified`
    : 'No bundle loaded';
}

function loadCurrentEvidence() {
  $('evidence-json').value = JSON.stringify(api.exportBundle(currentState), null, 2);
  resetVerification();
  announce('Current run loaded into the evidence editor. Run verification to check it.');
}

function verifyEvidence() {
  resetVerification();
  let result;
  try {
    if (!$('evidence-json').value.trim())
      throw new Error('Load a run or import a JSON bundle before verifying.');
    if (new TextEncoder().encode($('evidence-json').value).length > 2_000_000)
      throw new Error('This demo accepts evidence bundles up to 2 MB.');
    const bundle = JSON.parse($('evidence-json').value);
    result = api.verifyBundle(bundle);
  } catch (error) {
    result = { ok: false, errors: [error.message] };
  }
  $('verification-title').textContent = result.ok ? 'Replay verified' : 'Record rejected';
  $('verification-copy').textContent = result.ok
    ? 'All simulated decisions and balances match the supplied event sequence.'
    : 'The record could not be accepted. Correct the reported issues or load a fresh fixture.';
  $('verification-icon').className = 'square ' + (result.ok ? 'positive' : 'negative');
  $('verification-icon').innerHTML = icon(result.ok ? 'circle-check' : 'circle-x');
  $('verification-errors').hidden = result.ok;
  const errors = (result.errors || []).map((error) =>
    typeof error === 'string' ? error : error.message || JSON.stringify(error),
  );
  $('verification-errors').innerHTML = errors.map((error) => `<li>${escapeText(error)}</li>`).join('');
  if (result.ok && result.state) {
    importedVerifiedState = result.state;
    $('load-verified').disabled = false;
    const view = result.view || api.getView(result.state);
    $('verification-meta').innerHTML = [
      ['Evidence scope', 'Simulated evidence'],
      ['Scenario', view.title],
      ['Records replayed', view.timeline?.length ?? '—'],
      ['Payment state', humanize(view.paymentStatus)],
      ['Delivery state', humanize(view.deliveryStatus)],
    ]
      .map(([key, value]) => `<dt>${escapeText(key)}</dt><dd>${escapeText(value)}</dd>`)
      .join('');
  }
  $('editor-size').textContent =
    `${new TextEncoder().encode($('evidence-json').value).length.toLocaleString()} bytes · ${result.ok ? 'Verified' : 'Rejected'}`;
  announce(`${result.ok ? 'Evidence verified.' : 'Evidence rejected.'} ${errors.join(' ')}`);
}

function bindEvents() {
  document.querySelectorAll('[data-tab]').forEach((button) => {
    button.addEventListener('click', () => {
      selectTab(button.dataset.tab);
    });
    button.addEventListener('keydown', (event) => {
      const tabs = [...document.querySelectorAll('[data-tab]')];
      const index = tabs.indexOf(button);
      let target;
      if (event.key === 'ArrowRight') target = tabs[(index + 1) % tabs.length];
      if (event.key === 'ArrowLeft') target = tabs[(index + tabs.length - 1) % tabs.length];
      if (event.key === 'Home') target = tabs[0];
      if (event.key === 'End') target = tabs[tabs.length - 1];
      if (target) {
        event.preventDefault();
        selectTab(target.dataset.tab);
        target.focus();
      }
    });
  });
  $('hero-lab-link').addEventListener('click', () => {
    setScenario('late-settlement');
    selectTab('lab');
    $('step-button').focus();
  });
  $('footer-notes').addEventListener('click', () => {
    selectTab('notes');
  });
  document.querySelector('.brand').addEventListener('click', () => {
    selectTab('lab');
  });
  window.addEventListener('hashchange', () => selectTab(location.hash.slice(1), false));
  $('step-button').addEventListener('click', step);
  $('run-button').addEventListener('click', toggleRun);
  $('reset-button').addEventListener('click', () => setScenario(api.getView(currentState).scenarioId));
  $('retry-button').addEventListener('click', () => {
    const output = api.attemptRetry(currentState);
    currentState = output.state;
    render();
    showFeedback(output.result);
  });
  $('export-run').addEventListener('click', () => {
    downloadJSON(
      api.exportBundle(currentState),
      `PayLatch_${api.getView(currentState).scenarioId}_Evidence.json`,
    );
    announce('Evidence JSON exported.');
  });
  $('inspect-current').addEventListener('click', () => {
    loadCurrentEvidence();
    selectTab('evidence');
    $('tab-evidence').focus();
  });
  $('load-current').addEventListener('click', loadCurrentEvidence);
  $('verify-evidence').addEventListener('click', verifyEvidence);
  $('evidence-json').addEventListener('input', resetVerification);
  $('evidence-file').addEventListener('change', async (event) => {
    const file = event.target.files[0];
    if (!file) return;
    if (file.size > 2_000_000) {
      $('evidence-json').value = '';
      resetVerification();
      $('verification-title').textContent = 'File too large';
      $('verification-copy').textContent = 'Choose a JSON evidence bundle smaller than 2 MB.';
      $('verification-icon').className = 'square negative';
      $('verification-icon').innerHTML = icon('circle-x');
      event.target.value = '';
      announce('Evidence file rejected: larger than 2 MB.');
      return;
    }
    try {
      $('evidence-json').value = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      resetVerification();
      announce(`Loaded ${file.name}. Run verification to inspect the evidence.`);
    } catch {
      $('evidence-json').value = '';
      resetVerification();
      $('verification-title').textContent = 'File could not be read';
      $('verification-copy').textContent = 'Try selecting the JSON file again.';
      announce('The selected file could not be read.');
    }
    event.target.value = '';
  });
  $('download-evidence').addEventListener('click', () => {
    if (!$('evidence-json').value.trim()) loadCurrentEvidence();
    downloadJSON($('evidence-json').value, 'PayLatch_Inspected_Evidence.json');
    announce('Editor JSON exported. Verification status is shown separately.');
  });
  $('load-verified').addEventListener('click', () => {
    if (!importedVerifiedState) return;
    stopRun();
    currentState = importedVerifiedState;
    $('action-feedback').hidden = true;
    render();
    selectTab('lab');
    $('tab-lab').focus();
    announce('Verified synthetic run opened in the payment lab.');
  });
}

async function loadVerificationSummary() {
  try {
    const response = await fetch('./verification.json', { cache: 'no-store' });
    if (!response.ok) return;
    const { tests, portable } = await response.json();
    if (portable) {
      for (const link of document.querySelectorAll('a[download]')) {
        link.href = './PayLatch_Coinbase_Engineering_Brief.pdf';
        link.setAttribute('aria-label', 'Download engineering brief');
        link.innerHTML =
          icon('file-down') +
          (link.classList.contains('pack') ? 'Review brief' : 'Download engineering brief');
      }
    }
    const { passed, total } = tests;
    if (Number.isInteger(passed) && Number.isInteger(total) && total > 0 && passed <= total) {
      $('verification-summary').innerHTML =
        `<strong>${passed} of ${total} core tests passed</strong><p>The review pack includes test output and source checksums. The tests use local fixtures and mock services.</p>`;
    }
  } catch {
    /* An optional artifact never blocks the interactive lab. */
  }
}

async function initialize() {
  try {
    api = await import('./scenarios.mjs');
    if (!Array.isArray(api.SCENARIOS) || !api.SCENARIOS.length)
      throw new Error('No scenarios were supplied by the engine.');
    icons();
    renderScenarioList();
    bindEvents();
    setScenario(api.SCENARIOS[0].id);
    selectTab(location.hash.slice(1), false);
    loadVerificationSummary();
  } catch (error) {
    $('fatal-error').hidden = false;
    $('fatal-error').textContent =
      `The interactive engine could not start: ${error.message}. Reload the page or open the review pack to inspect the source.`;
    $('scenario-title').textContent = 'Engine unavailable';
    $('scenario-summary').textContent = 'The page could not load its local scenario module.';
    announce('The payment engine could not start.');
  }
}

initialize();
