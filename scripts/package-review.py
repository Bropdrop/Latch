"""Package only reviewed files. No hosting identity, Git state, database or installed dependencies."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import zipfile

root = Path(__file__).resolve().parents[1]
os.chdir(root)
parser = argparse.ArgumentParser()
parser.add_argument('--output', type=Path, default=Path('dist/PayLatch_Coinbase_Review_Pack.zip'))
parser.add_argument('--brief', type=Path, default=Path('dist/PayLatch_Coinbase_Engineering_Brief.pdf'))
args = parser.parse_args()
output = args.output.resolve()
brief = args.brief.resolve()
if not brief.is_file() or not brief.read_bytes().startswith(b'%PDF'):
    parser.error('Render the engineering brief first.')
subprocess.run(['node','scripts/check-review.mjs'],check=True)
report = Path('verification/results.json')
record = json.loads(report.read_text())
paths = sorted(map(Path,record['sha256']))
for path in paths:
    if (path.is_absolute() or '..' in path.parts or path.is_symlink() or root not in path.resolve().parents
            or set(path.parts) & {'.git','.openai','node_modules','__pycache__'}
            or path.name.startswith('.env') or path.suffix in {'.zip','.db','.sqlite','.pem','.key'}):
        parser.error(f'Unexpected path {path}')
output.parent.mkdir(parents=True, exist_ok=True)
prefix = Path('PayLatch')
with zipfile.ZipFile(output,'w',zipfile.ZIP_DEFLATED,compresslevel=9) as archive:
    for path in paths + [report]:
        archive.write(path,prefix / path)
    # An unpacked copy offers the included PDF instead of recursively linking to its own ZIP.
    metadata = dict(tests=record['tests'],portable=True,sourceRevision=record['sourceRevision'])
    archive.writestr(str(prefix / 'dist/verification.json'),json.dumps(metadata,indent=2)+'\n')
    archive.write(brief,prefix / 'dist/PayLatch_Coinbase_Engineering_Brief.pdf')
print(f'{output} ({output.stat().st_size:,} bytes)')
