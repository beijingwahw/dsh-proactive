"""Offline reproduction of the held-out write study from archived revisions."""
from pathlib import Path
import json,sys,subprocess
from hashlib import sha256

ROOT=Path(__file__).resolve().parents[1]
HERE=ROOT/'benchmarks'/'proactive'/'evidence-upgrade'/'phase3-batch151'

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
                    ('drift','write','write-host','write-journal'))
    expected.update(['docs/paired-write-batch151.md','scripts/verify-paired-write.py'])
    for n in range(145,151):
        folder=HERE.parent/f'phase3-batch{n}'
        deps=[folder/name for name in ('inputs.json','data.py','protocol.json','protocol.sha256')]
        deps.extend(folder.glob('source-*/snapshots.json'))
        deps.extend(folder.glob('meta-*.json'))
        expected.update(p.relative_to(ROOT).as_posix() for p in deps if p.exists())
    assert expected==set(files)
    for key,digest in files.items():
        raw=(ROOT/key).read_bytes()
        assert digest in (sha256(raw).hexdigest(),sha256(raw.replace(b'\r\n',b'\n')).hexdigest()),key
    for name in ['../phase3-batch139/corpus.py','../phase3-batch147/fit.py',
                 'counter.mjs','contracts.mjs','audit.py','faults.py','replay.mjs','results.py',
                 'suffix.py','replicate.py','geometry.py','probe.py','value.py',
                 'recover.mjs','journal.mjs','dispatch.mjs']:
        run(name)
    print('Verified original predictions, information boundaries, outcomes, local writes and native recovery.')
