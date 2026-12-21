"""Offline reproduction of the direction study from archived revisions."""
from pathlib import Path
import json,sys,subprocess
from hashlib import sha256

ROOT=Path(__file__).resolve().parents[1]
HERE=ROOT/'benchmarks'/'proactive'/'evidence-upgrade'/'phase3-batch149'

def run(name):
    path=HERE/name
    command=['node','--import','tsx'] if path.suffix=='.mjs' else [sys.executable,'-B']
    subprocess.run([*command,str(path)],cwd=ROOT,check=True)

if __name__=='__main__':
    if not __debug__ or sys.argv[1:]:raise SystemExit('run without flags and without -O')
    files=json.loads((HERE/'binding.json').read_bytes())
    expected={p.relative_to(ROOT).as_posix() for p in HERE.rglob('*') if p.is_file()
              and '__pycache__' not in p.parts and p.name!='binding.json'}
    expected.update('src/runtime/file-paired-'+k+'.ts' for k in
                    ('direction','direction-host','reference-path','reference-host','delayed','trial'))
    expected.update(['docs/paired-direction-batch149.md','scripts/verify-paired-direction.py'])
    assert expected==set(files)
    for key,digest in files.items():
        raw=(ROOT/key).read_bytes()
        assert digest in (sha256(raw).hexdigest(),sha256(raw.replace(b'\r\n',b'\n')).hexdigest()),key
    for name in ['../phase3-batch139/corpus.py','fit.py','counter.mjs','score.py','credit.py','support.py',
                 'faults.py','sensitivity.mjs','decision.py','scope.py','deletion.mjs','transfer.mjs','transfer.py',
                 'path-counter.mjs','path.py','path-redraw.mjs','recover.mjs','path-recover.mjs']:
        run(name)
    print('Verified direction choices, native operations, subsequent actions, costs and replay.')
