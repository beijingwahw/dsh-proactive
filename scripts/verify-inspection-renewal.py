"""Offline verification of daily renewal, actual archive evidence, and held-out decisions."""
from hashlib import sha256
from pathlib import Path
import json
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
BASE = ROOT / 'benchmarks/proactive/evidence-upgrade'
B = BASE / 'phase3-batch166'
FREEZE = '4d7f351502a74b47956721e7ef2b3a7685ec92ac74860c1bb78a26cceeaf13bf'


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
    files.update([Path(__file__).resolve(),ROOT/'docs/inspection-renewal-batch166.md'])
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
        '--moduleResolution','bundler','--types','node',str(B/'experiment.ts'),str(B/'variants/experiment.ts'),'src/runtime/file-inspection-exposure.ts')
    for name in ['counter.py','duration_counter.py','recovery.mjs','regression.py','grade_renewal.py',
                 'tamper.py','development.py','accounting.py','support.mjs','ablation.py','grade_channels.py']:
        print('Recomputing',name,flush=True)
        if name.endswith('.py'):
            run(sys.executable,'-B',str(B/name))
        else:
            run('node','--import','tsx',str(B/name))
    if reopen:
        run('node','--import','tsx',str(B/'restore.mjs'))
        run('node','--import','tsx',str(B/'variants/restore.mjs'))
    print('Reproduced decisions, native goals, costs and prefix losses. No production promotion.')


if __name__=='__main__':
    if not __debug__ or sys.argv[1:] not in ([],['--reopen']):
        raise SystemExit('Enable assertions. Optional flag --reopen')
    verify('--reopen' in sys.argv)
