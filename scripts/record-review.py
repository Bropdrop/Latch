"""Capture a local release from committed code, existing SDK output and a public block probe."""
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess

root = Path(__file__).resolve().parents[1]
os.chdir(root)
v = Path('verification')
v.mkdir(exist_ok=True)
brief = Path('dist/PayLatch_Coinbase_Engineering_Brief.pdf')
archive = Path('dist/PayLatch_Coinbase_Review_Pack.zip')


def run(*args, **extra):
    return subprocess.check_output(args, text=True, **extra).strip()


def tap(destination, files, **extra):
    output = run('node', '--test', '--test-reporter=tap', *files, **extra)
    dest = v / destination
    dest.write_text(output + '\n')
    stats = {k: int(n) for k,n in re.findall(r'^# (tests|pass|fail|cancelled|skipped|todo) (\d+)$',output,re.M)}
    if not stats.get('tests') or stats['tests'] != stats.get('pass'):
        raise RuntimeError(f'Review blocked by incomplete results in {destination}')
    return dict(passed=stats['pass'],total=stats['tests'],failed=stats['fail'],
                skipped=stats['skipped'],cancelled=stats['cancelled'])


def write(path, data):
    path.write_text(json.dumps(data,indent=2)+'\n')


def sources():
    files = [Path(f) for f in run('git','ls-files','-z').split('\0') if f]
    keep = [f for f in files if f.parts[0] != 'verification' and f not in
            (brief, archive, Path('dist/verification.json'))]
    if run('git','status','--porcelain','--',*keep):
        raise RuntimeError('Commit the source before recording its revision.')
    return keep


files = sources()
revision = run('git','rev-parse','HEAD')
tests = tap('test-results.tap',sorted(Path('tests').glob('*.test.mjs')))
safe = tap('authority.tap',['contracts/safe.test.mjs'],
           env={**os.environ, 'SAFE_TRACE':str(root/v/'authority.json')})
write(v/'recovery.json',json.loads(run('node','scripts/recover-purchase.mjs')))
browser = run('python3','scripts/browser-check.py')
(v/'browser.txt').write_text(browser+'\n')
print(browser)
if files != sources() or run('git','rev-parse','HEAD') != revision:
    raise RuntimeError('Source changed during the checks.')
files += [v/name for name in ('authority.json','authority.tap','network.json','wallet-sdk.txt',
                              'test-results.tap','recovery.json','lab.json','browser.txt',
                              'timeout.png','mobile.png','recovered.png','replay.png')]
if any(f.is_symlink() or not f.is_file() for f in files):
    raise RuntimeError('Source or evidence missing, or a symlink was supplied.')
record = dict(version=json.loads(Path('package.json').read_text())['version'],
              sourceRevision=revision, reviewedAt=datetime.datetime.now(datetime.timezone.utc).isoformat(),
              node=run('node','--version'), command='node --test --test-reporter=tap tests/*.test.mjs',
              tests=tests, safeTests=safe, liveCoinbaseTested=False, publicRpcScope='chain and block only',
              sha256={str(f):hashlib.sha256(f.read_bytes()).hexdigest() for f in sorted(files)})
write(v/'results.json',record)
write(Path('dist/verification.json'),{'tests':tests,'portable':False,'sourceRevision':revision})
print(run('node','scripts/check-review.mjs'))
