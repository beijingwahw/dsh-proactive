"""Offline B176 replay. Bind the actual native trial and compare all write permissions."""
from hashlib import sha256
from pathlib import Path
import runpy,sys,json,subprocess
ROOT=Path(__file__).resolve().parents[1]
BASE=ROOT/'benchmarks/proactive/evidence-upgrade'
HERE=BASE/'phase3-batch176'
PARENT='03546c6441104dece65f6cf72c60d06d8ddf11561e3403211995c97e7a4503b6'
PIN='89f10137adeef52b12f3aa643e7d9f0563ebed33a2adceea4d4dbc8b93420f1d'


def digest(p):
    raw=p.read_bytes()
    return sha256(raw if BASE in p.parents else raw.replace(b'\r\n',b'\n')).hexdigest()


def manifest():
    parent=BASE/'phase3-batch175/binding.json'
    script=ROOT/'scripts/verify-inspection-purchase.py'
    assert digest(parent)==PARENT and runpy.run_path(str(script))['manifest']()==json.loads(parent.read_bytes())
    paths={p for p in HERE.rglob('*') if p.is_file() and '__pycache__' not in p.parts and p!=HERE/'binding.json'}
    paths.update([parent,script,ROOT/'docs/inspection-credit-batch176.md',ROOT/'src/runtime/file-inspection-credit.ts'])
    return {p.relative_to(ROOT).as_posix():digest(p) for p in sorted(paths)}


def verify():
    assert digest(HERE/'binding.json')==PIN and manifest()==json.loads((HERE/'binding.json').read_bytes())
    def run(*args):subprocess.run(args,cwd=ROOT,check=True)
    run('node','node_modules/typescript/bin/tsc','--noEmit','--pretty','false')
    run('node','--import','tsx',HERE/'counter.mjs')
    for script in ('record176','score176','sufficiency'):run(sys.executable,'-B',HERE/(script+'.py'))
    print('B176 verified. Post hoc only.')


if __name__=='__main__':
    if not __debug__ or sys.argv[1:]:raise SystemExit('enable assertions, no arguments')
    verify()
