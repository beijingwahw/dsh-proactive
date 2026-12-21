"""Offline check of the registered native timing replication and bound."""
from hashlib import sha256
from pathlib import Path
import json,subprocess,sys,runpy

ROOT=Path(__file__).resolve().parents[1]
BASE=ROOT/'benchmarks/proactive/evidence-upgrade'
HERE=BASE/'phase3-batch174'
FREEZE='db4c3d9b8750492f8426e24ba44522748a9c28a0474b2ad5a8c671ccafeed64e'
PIN='b085a6f07655d0d499c80829281443097350dda93d9b309d144b149051547d99'


def digest(p):
    raw=p.read_bytes()
    return sha256(raw if BASE in p.parents else raw.replace(b'\r\n',b'\n')).hexdigest()


def manifest():
    assert digest(HERE/'freeze.json')==FREEZE
    frozen=json.loads((HERE/'freeze.json').read_bytes())
    for name,value in frozen.items():assert digest(ROOT/name)==value,name
    original=runpy.run_path(str(ROOT/'scripts/verify-inspection-history-value.py'))
    assert original['manifest']()==json.loads((BASE/'phase3-batch173'/'binding.json').read_bytes())
    paths={p for p in HERE.rglob('*') if p.is_file() and '__pycache__' not in p.parts and p!=HERE/'binding.json'}
    paths.update({ROOT/'docs/inspection-bounded-timing-batch174.md',ROOT/'scripts/verify-inspection-history-value.py'})
    return {**frozen,**{p.relative_to(ROOT).as_posix():digest(p) for p in sorted(paths)}}


def verify():
    assert digest(HERE/'binding.json')==PIN and manifest()==json.loads((HERE/'binding.json').read_bytes())
    def run(*args):subprocess.run(args,cwd=ROOT,check=True)
    run('node','node_modules/typescript/bin/tsc','--noEmit','--pretty','false')
    for script in ('test','stress','necessity','replay'):run('node','--import','tsx',HERE/(script+'.mjs'))
    run(sys.executable,'-B',HERE/'score174.py')
    run(sys.executable,'-B',HERE/'faults174.py')
    run(sys.executable,'-B',HERE/'threshold.py')
    print('B174 verified. No promotion.')


if __name__=='__main__':
    if not __debug__ or sys.argv[1:]:raise SystemExit('enable assertions, no arguments')
    verify()
