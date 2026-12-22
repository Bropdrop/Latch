"""Local UI regression and screenshot run. Requires Python Playwright and Chromium."""
import functools
import http.server
import json
import shutil
import threading
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[1]
out = root / 'verification'
out.mkdir(exist_ok=True)


class Static(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def check(browser, width):
    page = browser.new_page(viewport={'width':width, 'height':920}, reduced_motion='reduce')
    page.set_default_timeout(10000)
    errors = []
    page.on('pageerror', lambda exc: errors.append(str(exc)))
    page.on('requestfailed', lambda req: print(req.url,req.failure,flush=True))
    page.on('response', lambda r: errors.append(r.url) if r.status >= 400 else None)
    page.goto(f'http://127.0.0.1:{server.server_port}/', wait_until='networkidle')
    click = lambda name: page.locator('#'+name).click()
    get = lambda name: page.locator('#'+name).inner_text()
    def fit():
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), width

    def capture(name):
        page.mouse.move(1,1)
        page.evaluate('window.scrollTo(0,0)')
        page.screenshot(path=out / (name+'.png'), full_page=True)

    expect(page.locator('#payment-state')).to_have_text('Reserved',timeout=10000)
    fit()
    click('step-button')
    assert get('payment-state') == 'Uncertain'
    click('retry-button')
    assert 'second purchase is blocked' in get('action-feedback')
    assert get('budget-held') == '10.00'
    assert get('budget-settled') == '0.00'
    if width == 1440:
        capture('timeout')
    if width == 390:
        capture('mobile')
    click('step-button')
    click('step-button')
    assert get('payment-state') == 'Confirmed' and get('delivery-state') == 'Not received'
    assert get('budget-held') == '0.00'
    assert get('budget-settled') == '10.00'
    click('step-button')
    assert get('delivery-state') == 'Received'
    if width == 1440:
        capture('recovered')
    with page.expect_download() as download:
        click('export-run')
    data = json.loads(download.value.path().read_text())
    assert data['synthetic'] and len(data['events']) == 6
    if width == 1440:
        (out / 'lab.json').write_text(json.dumps(data, indent=2)+'\n')
    click('inspect-current')
    fit()
    click('verify-evidence')
    assert get('verification-title') == 'Replay verified'
    data['expected']['budget']['spent']='0'
    page.fill('#evidence-json',json.dumps(data))
    assert page.is_disabled('#load-verified')
    click('verify-evidence')
    assert get('verification-title') == 'Record rejected'
    assert page.is_disabled('#load-verified')
    page.set_input_files('#evidence-file', {'name':'trace.json','mimeType':'application/json','buffer':download.value.path().read_bytes()})
    expect(page.locator('#verification-title')).to_have_text('Ready to inspect')
    click('verify-evidence')
    assert get('verification-title') == 'Replay verified'
    if width == 1440:
        capture('replay')
    click('load-verified')
    assert get('delivery-state') == 'Received'
    click('tab-notes')
    fit()
    click('hero-lab-link')
    assert get('payment-state') == 'Reserved'
    click('selector')
    page.keyboard.press('Escape')
    assert page.is_hidden('#scenario-list')
    cases = page.locator('[data-scenario]').evaluate_all('(els)=>els.map(e=>e.dataset.scenario)')
    assert len(cases)==8
    for case in cases:
        click('selector')
        page.locator(f'[data-scenario="{case}"]').click()
        fit()
        if width in [1440,390]:
            click('run-button')
            expect(page.locator('#run-button')).to_have_text('Run again')
            fit()
            if case == 'refund-lifecycle':
                assert get('refund-state')=='Full'
                assert get('budget-available')=='10.00'
            if case == 'missing-content':
                assert get('payment-state') == 'Confirmed' and get('delivery-state')=='Not received'
            if case == 'job-recovery':
                assert get('delivery-state')=='Received' and get('budget-settled')=='10.00'
            if case == 'policy-refusal':
                assert get('budget-held')=='0.00' and get('authorization-state')=='Refused'
            if case == 'duplicate-callback':
                assert get('budget-settled')=='10.00'
            click('inspect-current')
            click('verify-evidence')
            assert get('verification-title')=='Replay verified'
            click('load-verified')
    click('reset-button')
    click('run-button')
    click('run-button')
    assert get('run-button')=='Run scenario'
    assert not errors, errors
    print(f'PASS {width}px. Timeout, retry, recovery, JSON download/import, tamper refusal, tabs, scenario selection, pause and reset.'
          + (' Completed and replayed all eight cases.' if width in (1440,390) else ''),flush=True)
    page.close()


with http.server.ThreadingHTTPServer(('127.0.0.1',0), functools.partial(Static, directory=str(root/'dist'))) as server:
    threading.Thread(target=server.serve_forever, daemon=True).start()
    with sync_playwright() as playwright:
        browser=playwright.chromium.launch(executable_path=shutil.which('chromium'))
        print('Headless Chromium', browser.version, flush=True)
        for width in [820,320,1024,1440,390]:
            check(browser,width)
        browser.close()
    server.shutdown()
