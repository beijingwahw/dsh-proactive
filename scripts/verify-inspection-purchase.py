"""Verify the B175 purchase learner, native outcomes and post-hoc diagnostics."""
from pathlib import Path
from hashlib import sha256
import sys,json,subprocess,runpy
ROOT=Path(__file__).resolve().parents[1]
BASE=ROOT/'benchmarks/proactive/evidence-upgrade'
HERE=BASE/'phase3-batch175'
FREEZE='b990a248ed7cafdde339e742222ea287972a28f1c0692a537c9057f993fbc5ab'
PIN='03546c6441104dece65f6cf72c60d06d8ddf11561e3403211995c97e7a4503b6'


def digest(p):
    b=p.read_bytes()
    return sha256(b if BASE in p.parents else b.replace(b'\r\n',b'\n')).hexdigest()


def manifest():
    assert digest(HERE/'freeze.json')==FREEZE
    frozen=json.loads((HERE/'freeze.json').read_bytes())
    for name,h in frozen.items():assert digest(ROOT/name)==h,name
    p=ROOT/'scripts/verify-inspection-bounded-timing.py'
    assert runpy.run_path(str(p))['manifest']()==json.loads((BASE/'phase3-batch174'/'binding.json').read_bytes())
    paths={x for x in HERE.rglob('*') if x.is_file() and '__pycache__' not in x.parts
           and x!=HERE/'binding.json' and x.suffix!='.log'}
    paths.update([p,ROOT/'docs/inspection-purchase-batch175.md',ROOT/'src/runtime/file-inspection-projection.ts'])
    return {**frozen,**{x.relative_to(ROOT).as_posix():digest(x) for x in sorted(paths)}}


def verify():
    assert digest(HERE/'binding.json')==PIN and manifest()==json.loads((HERE/'binding.json').read_bytes())
    def run(*args):subprocess.run(args,cwd=ROOT,check=True)
    run('node','node_modules/typescript/bin/tsc','--noEmit','--pretty','false')
    run(sys.executable,'-B',HERE/'oracle175.py')
    for script in ['regression','replay']:run('node','--import','tsx',HERE/(script+'.mjs'))
    for script in ['score175','tamper','attribution175']:run(sys.executable,'-B',HERE/(script+'.py'))
    for script in ['projection-test','projection']:run('node','--import','tsx',HERE/(script+'.mjs'))
    run(sys.executable,'-B',HERE/'grade_projection.py')
    print('B175 verified. No promotion.')


if __name__=='__main__':
    if not __debug__ or sys.argv[1:]:raise SystemExit('enable assertions, no arguments')
    verify()
