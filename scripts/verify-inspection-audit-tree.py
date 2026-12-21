"""Offline replay of B179 sequential audit and temporal transfer."""
from hashlib import sha256
from pathlib import Path
import runpy,sys,json,subprocess
ROOT=Path(__file__).resolve().parents[1]
BASE=ROOT/'benchmarks/proactive/evidence-upgrade'
HERE=BASE/'phase3-batch179'
PARENT='2ed126f69ee949e4d1d3a8a67fc96c9863ed392d8cd20ffda276afb21a887180'
FREEZE='8416041e904c253dcfe4075a521c9a6c360a49f6e7d9efd9552c8be284658551'
PIN='1eb0c16a60048081b6c364d26f103c57c4d2e7a2dea03f71da432ca62dc4f5da'


def digest(p):
    raw=p.read_bytes()
    return sha256(raw if BASE in p.parents else raw.replace(b'\r\n',b'\n')).hexdigest()


def manifest():
    parent=BASE/'phase3-batch178/binding.json'
    script=ROOT/'scripts/verify-inspection-transfer-audit.py'
    assert digest(parent)==PARENT and runpy.run_path(str(script))['manifest']()==json.loads(parent.read_bytes())
    assert digest(HERE/'freeze.json')==FREEZE
    frozen=json.loads((HERE/'freeze.json').read_bytes())
    for name,h in frozen.items():assert digest(ROOT/name)==h,name
    paths={p for p in HERE.rglob('*') if p.is_file() and '__pycache__' not in p.parts and
           p!=HERE/'binding.json' and p.suffix!='.log'}
    paths.add(ROOT/'docs/inspection-audit-tree-batch179.md')
    return {**frozen,**{p.relative_to(ROOT).as_posix():digest(p) for p in sorted(paths)}}


def verify():
    assert digest(HERE/'binding.json')==PIN and manifest()==json.loads((HERE/'binding.json').read_bytes())
    def run(*args):subprocess.run(args,cwd=ROOT,check=True)
    run('node','node_modules/typescript/bin/tsc','--noEmit','--pretty','false')
    run('node','--import','tsx',HERE/'counter.mjs')
    for name in ('mechanism','reference'):run(sys.executable,'-B',HERE/(name+'.py'))
    run('node','--import','tsx',HERE/'replay.mjs')
    for i in range(len(json.loads((HERE/'inputs.json').read_bytes())['eligible'])):
        run('node','--import','tsx',HERE/'audit.mjs',str(i))
    for name in ('score179','diagnose179'):run(sys.executable,'-B',HERE/(name+'.py'))
    for batch in ('175','179'):run(sys.executable,'-B',HERE/'witness.py',batch)
    run(sys.executable,'-B',HERE/'report.py','179')
    print('B179 verified. No promotion.')


if __name__=='__main__':
    if not __debug__ or sys.argv[1:]:raise SystemExit('enable assertions, no arguments')
    verify()
