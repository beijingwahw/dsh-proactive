"""Offline verification of multi-step audit, actual archive evidence, and held-out decisions."""
from hashlib import sha256
from pathlib import Path
import json
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
BASE = ROOT / 'benchmarks/proactive/evidence-upgrade'
B = BASE / 'phase3-batch164'
FREEZE = 'f0ce01ec5812bd138d39af4e7dd499eaed5cdf44408d1e262e91ef4bdd700bf8'


def digest(name):
    p = ROOT/name
    raw = p.read_bytes()
    if BASE not in p.parents and p.suffix in {'.py','.ts','.md','.json','.mjs'}:
        raw = raw.replace(b'\r\n',b'\n')
    return sha256(raw).hexdigest()


def required():
    files = {p for p in B.rglob('*')
             if p.is_file() and '__pycache__' not in p.parts and p != B/'binding.json'}
    files.update(ROOT/n for n in json.loads((B/'freeze.json').read_bytes()))
    for k in (155,156,158,159,160,162,163):
        files.update(BASE/f'phase3-batch{k}'/(name+'.json') for name in ('inputs','protocol','prior'))
    files.update([Path(__file__).resolve(),ROOT/'docs/inspection-transfer-batch164.md'])
    return sorted(p.relative_to(ROOT).as_posix() for p in files)


def run(*args):
    subprocess.run(args,cwd=ROOT,check=True)


def verify(reopen=False):
    assert sha256((B/'freeze.json').read_bytes()).hexdigest()==FREEZE
    m=json.loads((B/'binding.json').read_bytes())
    assert sorted(m)==required(),'missing or unexpected artifact'
    for name,expected in m.items():
        assert digest(name)==expected,name
    print('Verified',len(m),'bindings. Checking semantics.',flush=True)
    ts=['node','node_modules/typescript/bin/tsc','--noEmit','--pretty','false']
    run(*ts)
    run(*ts,'--ignoreConfig','--strict','--skipLibCheck','--target','ES2022','--module','ESNext',
        '--moduleResolution','bundler','--types','node',str(B/'experiment.ts'))
    for name in ['counter.py','recovery.mjs','regression.py','grade_transfer.py','tamper.py','temporal.py']:
        print('Recomputing',name,flush=True)
        if name.endswith('.py'):
            run(sys.executable,'-B',str(B/name))
        else:
            run('node','--import','tsx',str(B/name))
    if reopen:
        run('node','--import','tsx',str(B/'restore.mjs'))
    print('Reproduced decisions, native goals, costs and bounds. No production promotion.')


if __name__=='__main__':
    if not __debug__ or sys.argv[1:] not in ([],['--reopen']):
        raise SystemExit('Enable assertions. Optional flag --reopen')
    verify('--reopen' in sys.argv)
