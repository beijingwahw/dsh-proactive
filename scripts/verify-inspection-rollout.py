"""Offline replay of the B177 risk and information-value trial."""
from hashlib import sha256
from pathlib import Path
import runpy,sys,json,subprocess
ROOT=Path(__file__).resolve().parents[1]
BASE=ROOT/'benchmarks/proactive/evidence-upgrade'
HERE=BASE/'phase3-batch177'
PARENT='89f10137adeef52b12f3aa643e7d9f0563ebed33a2adceea4d4dbc8b93420f1d'
FREEZE='a39b6179a91237e063cf37aef62e7e0c674633d06167b6887644e50ddb36cca6'
PIN='6d70e112ab566b5fa6d1f39bec727af6eb8415b708a4d04c644401bd73e7423f'


def digest(p):
    raw=p.read_bytes()
    return sha256(raw if BASE in p.parents else raw.replace(b'\r\n',b'\n')).hexdigest()


def manifest():
    parent=BASE/'phase3-batch176/binding.json'
    script=ROOT/'scripts/verify-inspection-credit.py'
    assert digest(parent)==PARENT and runpy.run_path(str(script))['manifest']()==json.loads(parent.read_bytes())
    assert digest(HERE/'freeze.json')==FREEZE
    frozen=json.loads((HERE/'freeze.json').read_bytes())
    for name,h in frozen.items():assert digest(ROOT/name)==h,name
    paths={p for p in HERE.rglob('*') if p.is_file() and '__pycache__' not in p.parts and
           p!=HERE/'binding.json' and p.suffix!='.log'}
    paths.add(ROOT/'docs/inspection-rollout-batch177.md')
    paths.update(ROOT/'src/runtime'/('file-inspection-'+name+'.ts')
                 for name in ('projection','envelope','audit-policy'))
    return {**frozen,**{p.relative_to(ROOT).as_posix():digest(p) for p in sorted(paths)}}


def verify():
    assert digest(HERE/'binding.json')==PIN and manifest()==json.loads((HERE/'binding.json').read_bytes())
    def run(*args):subprocess.run(args,cwd=ROOT,check=True)
    run('node','node_modules/typescript/bin/tsc','--noEmit','--pretty','false')
    run(sys.executable,'-B',HERE/'counter.py')
    for script in ('regression','boundaries','replay'):run('node','--import','tsx',HERE/(script+'.mjs'))
    for script in ('score177','tamper','contrast'):run(sys.executable,'-B',HERE/(script+'.py'))
    for script in ('projection','envelope','audit','meter'):run('node','--import','tsx',HERE/(script+'.mjs'))
    for script in ('grade_projection','grade_envelope','grade_audit'):run(sys.executable,'-B',HERE/(script+'.py'))
    print('B177 verified. Research only.')


if __name__=='__main__':
    if not __debug__ or sys.argv[1:]:raise SystemExit('enable assertions, no arguments')
    verify()
