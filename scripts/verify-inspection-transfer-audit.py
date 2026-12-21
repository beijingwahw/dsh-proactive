"""Retrospective B178 transfer. No activation or online learning."""
from hashlib import sha256
from pathlib import Path
import runpy,sys,json,subprocess
ROOT=Path(__file__).resolve().parents[1]
BASE=ROOT/'benchmarks/proactive/evidence-upgrade'
HERE=BASE/'phase3-batch178'
PARENT='6d70e112ab566b5fa6d1f39bec727af6eb8415b708a4d04c644401bd73e7423f'
PIN='2ed126f69ee949e4d1d3a8a67fc96c9863ed392d8cd20ffda276afb21a887180'


def digest(p):
    raw=p.read_bytes()
    return sha256(raw if BASE in p.parents else raw.replace(b'\r\n',b'\n')).hexdigest()


def manifest():
    parent=BASE/'phase3-batch177/binding.json'
    script=ROOT/'scripts/verify-inspection-rollout.py'
    assert digest(parent)==PARENT and runpy.run_path(str(script))['manifest']()==json.loads(parent.read_bytes())
    paths={p for p in HERE.rglob('*') if p.is_file() and '__pycache__' not in p.parts and p!=HERE/'binding.json'}
    paths.update([parent,script,ROOT/'docs/inspection-audit-transfer-batch178.md'])
    return {p.relative_to(ROOT).as_posix():digest(p) for p in sorted(paths)}


def verify():
    assert digest(HERE/'binding.json')==PIN and manifest()==json.loads((HERE/'binding.json').read_bytes())
    def run(*args):subprocess.run(args,cwd=ROOT,check=True)
    run('node','node_modules/typescript/bin/tsc','--noEmit','--pretty','false')
    run(sys.executable,'-B',BASE/'phase3-batch175/score175.py')
    run('node','--import','tsx',HERE/'transfer.mjs')
    for script in ('score178','rejection'):run(sys.executable,'-B',HERE/(script+'.py'))
    print('B178 verified. Retrospective transfer only.')


if __name__=='__main__':
    if not __debug__ or sys.argv[1:]:raise SystemExit('enable assertions, no arguments')
    verify()
