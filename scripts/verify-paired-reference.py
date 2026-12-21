"""Offline reproduction of the held-out reference study from archived revisions."""
from pathlib import Path
import json,sys,subprocess
from hashlib import sha256

ROOT=Path(__file__).resolve().parents[1]
HERE=ROOT/'benchmarks'/'proactive'/'evidence-upgrade'/'phase3-batch150'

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
                    ('direction','reference-path','reference-host','reference-journal'))
    expected.update(['docs/paired-reference-batch150.md','scripts/verify-paired-reference.py'])
    previous=HERE.with_name('phase3-batch149')
    expected.update((previous/name).relative_to(ROOT).as_posix() for name in
        ('scope.py','inputs.json','path-redraw.json','sensitivity.json'))
    expected.update(p.relative_to(ROOT).as_posix() for p in previous.glob('source-*/snapshots.json'))
    assert expected==set(files)
    for key,digest in files.items():
        raw=(ROOT/key).read_bytes()
        assert digest in (sha256(raw).hexdigest(),sha256(raw.replace(b'\r\n',b'\n')).hexdigest()),key
    for name in ['../phase3-batch149/path-counter.mjs','controls.mjs','confirm.py','faults.py',
                 'attribution.py','stability.py','recover.mjs','journal.mjs','dispatch.mjs']:
        run(name)
    print('Verified held-out native tasks, reference labels, paired controls and reconstruction.')
