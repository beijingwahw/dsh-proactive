"""Offline replay of B180 independent replication and synthetic twins."""
from hashlib import sha256
from pathlib import Path
import runpy,sys,json,subprocess
ROOT=Path(__file__).resolve().parents[1]
BASE=ROOT/'benchmarks/proactive/evidence-upgrade'
HERE=BASE/'phase3-batch180'
PARENT='1eb0c16a60048081b6c364d26f103c57c4d2e7a2dea03f71da432ca62dc4f5da'
FREEZE='f0ff6505f66433870552f1b0b50966f17f16f88b2b59c02aa0c9cc73b225cf87'
PIN='0cde05efa4c1793a9d55421d33c3260db0cad6ac21d6ac842338d1f034c4388c'


def digest(p):
    raw=p.read_bytes()
    return sha256(raw if BASE in p.parents else raw.replace(b'\r\n',b'\n')).hexdigest()


def manifest():
    parent=BASE/'phase3-batch179/binding.json'
    script=ROOT/'scripts/verify-inspection-audit-tree.py'
    assert digest(parent)==PARENT and runpy.run_path(str(script))['manifest']()==json.loads(parent.read_bytes())
    assert digest(HERE/'freeze.json')==FREEZE
    frozen=json.loads((HERE/'freeze.json').read_bytes())
    for name,h in frozen.items():assert digest(ROOT/name)==h,name
    paths={p for p in HERE.rglob('*') if p.is_file() and '__pycache__' not in p.parts and
           p!=HERE/'binding.json' and p.suffix!='.log'}
    paths.update([parent,script])
    paths.add(ROOT/'docs/inspection-audit-tree-batch180.md')
    return {**frozen,**{p.relative_to(ROOT).as_posix():digest(p) for p in sorted(paths)}}


def verify():
    assert digest(HERE/'binding.json')==PIN and manifest()==json.loads((HERE/'binding.json').read_bytes())
    replay=ROOT/'scripts/replay-inspection-audit.mjs'
    assert digest(replay)=='c4c509f0284a64d85f97474099c76f034e5e1070262f6bbe8c892fcaad64190e'
    def run(*args):subprocess.run(args,cwd=ROOT,check=True)
    run('node','node_modules/typescript/bin/tsc','--noEmit','--pretty','false')
    run('node','--import','tsx',HERE/'replay.mjs')
    for i in range(len(json.loads((HERE/'inputs.json').read_bytes())['eligible'])):
        run('node','--import','tsx',replay,str(i))
    for name in ('score179','diagnose179'):run(sys.executable,'-B',HERE/(name+'.py'))
    run(sys.executable,'-B',HERE/'twins.py')
    prior=BASE/'phase3-batch179'
    for name in ('witness','report'):run(sys.executable,'-B',prior/(name+'.py'),'180')
    print('B180 verified. No promotion.')


if __name__=='__main__':
    if not __debug__ or sys.argv[1:]:raise SystemExit('enable assertions, no arguments')
    verify()
