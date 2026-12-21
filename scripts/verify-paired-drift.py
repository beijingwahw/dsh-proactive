"""Offline reproduction of the paired drift study from archived revisions."""
from pathlib import Path
import json,sys,subprocess
from hashlib import sha256

ROOT=Path(__file__).resolve().parents[1]
HERE=ROOT/'benchmarks'/'proactive'/'evidence-upgrade'/'phase3-batch147'

def run(name):
    path=HERE/name
    command=['node','--import','tsx'] if path.suffix=='.mjs' else [sys.executable,'-B']
    subprocess.run([*command,str(path)],cwd=ROOT,check=True)

if __name__=='__main__':
    if not __debug__ or sys.argv[1:]:raise SystemExit('run without flags and without -O')
    for name in ['../phase3-batch139/corpus.py','fit.py','counter.mjs','boundary.mjs','score.py','credit.py',
                 'support.py','faults.py','sensitivity.mjs','decision.py','history.py','retention.py',
                 'transient.py','transient.mjs','recover.mjs']:
        run(name)
    for key,digest in json.loads((HERE/'binding.json').read_bytes()).items():
        raw=(ROOT/key).read_bytes()
        assert digest in (sha256(raw).hexdigest(),sha256(raw.replace(b'\r\n',b'\n')).hexdigest()),key
    print('Verified archived drift decisions, native outcomes, branch credit and replay.')
