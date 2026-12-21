"""Verify both the exploratory experiment and its new-source follow-up offline."""
from hashlib import sha256
from pathlib import Path
import json
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
BASE = ROOT / 'benchmarks/proactive/evidence-upgrade'
A = BASE / 'phase3-batch161'
B = BASE / 'phase3-batch162'
FREEZE = '22cf1234f5b5896992a1c85979c4bc54a5a1a29e4a1c9fb00e23e6a1faf25297'


def digest(name):
    p = ROOT/name
    raw = p.read_bytes()
    if BASE not in p.parents and p.suffix in {'.py','.ts','.md','.json','.mjs'}:
        raw = raw.replace(b'\r\n',b'\n')
    return sha256(raw).hexdigest()


def required():
    files = {p for folder in [A,B] for p in folder.rglob('*')
             if p.is_file() and '__pycache__' not in p.parts and p != B/'binding.json'}
    files.update(ROOT/n for n in json.loads((B/'freeze.json').read_bytes()))
    files.update(ROOT/n for n in json.loads((BASE/'phase3-batch160/binding.json').read_bytes()))
    for k in (155,156,158,159,160):
        files.update(BASE/f'phase3-batch{k}'/(s+'.json') for s in ('inputs','protocol','prior','binding','scores'))
    files.update([Path(__file__).resolve(), ROOT/'docs/inspection-joint-batch161.md',
                  ROOT/'docs/inspection-agreement-batch162.md'])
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
        '--moduleResolution','bundler','--types','node',str(A/'experiment.ts'),str(B/'experiment.ts'))
    original=(ROOT/'src/runtime/file-inspection-experiment.ts').read_text(encoding='utf8')
    origin=original.replace("from './","from '../../../../src/runtime/")
    for folder,trial,version in [
        (A,'./trial.js','joint'),(B,'../../../../src/runtime/file-inspection-agreement.js','agreement')]:
        expected=origin.replace('../../../../src/runtime/file-inspection-trial.js',trial).replace(
            'inspection-experiment.v1',version+'-experiment.v1')
        assert (folder/'experiment.ts').read_text(encoding='utf8')==expected
    for folder,suite in [(A,['counter','crosscheck','score_native','replay','credit']),
                         (B,['regression','score_native','contribution','leaveout','freeze_check'])]:
        for name in suite:
            print('Recomputing',folder.name,name,flush=True)
            run(sys.executable,'-B',str(folder/(name+'.py')))
        if reopen:
            run('node','--import','tsx',str(folder/'restore.mjs'))
    print('Reproduced both trials. No production promotion.')


if __name__=='__main__':
    if not __debug__ or sys.argv[1:] not in ([],['--reopen']):
        raise SystemExit('Enable assertions. Optional flag --reopen')
    verify('--reopen' in sys.argv)
