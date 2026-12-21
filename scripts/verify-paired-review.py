"""Offline replay of the locked training review in the file domain."""
from pathlib import Path
import json,sys,subprocess
from hashlib import sha256

ROOT=Path(__file__).resolve().parents[1]
HERE=ROOT/'benchmarks'/'proactive'/'evidence-upgrade'/'phase3-batch146'
if __name__=='__main__':
    if not __debug__ or sys.argv[1:]:raise SystemExit('run without flags and without -O')
    for name in ['counter.mjs','score.py','faults.py','support.py','shift.py','sensitivity.mjs','recover.mjs']:
        command=['node','--import','tsx'] if name.endswith('.mjs') else [sys.executable,'-B']
        subprocess.run([*command,str(HERE/name)],cwd=ROOT,check=True)
    for key,digest in json.loads((HERE/'binding.json').read_bytes()).items():
        raw=(ROOT/key).read_bytes()
        assert digest in (sha256(raw).hexdigest(),sha256(raw.replace(b'\r\n',b'\n')).hexdigest()),key
    print('Verified archived training review, decisions and native outcomes.')
