"""Offline verification of frozen decision menus, native execution, and randomized evaluation."""
from hashlib import sha256
from pathlib import Path
import json
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
BASE = ROOT / 'benchmarks/proactive/evidence-upgrade'
B = BASE / 'phase3-batch163'
FREEZE = '6b87dfdf3c57a19e82a38aae3f02340deed1b621c7f9556dc5ce0b10036f8bb2'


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
    for k in (155,156,158,159,160,162):
        files.update(BASE/f'phase3-batch{k}'/(name+'.json') for name in ('inputs','protocol','prior'))
    files.update([BASE/'phase3-batch162/native.json',ROOT/'src/runtime/file-inspection-revision-bounds.ts'])
    files.update([Path(__file__).resolve(),ROOT/'docs/inspection-regret-batch163.md'])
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
    original=(ROOT/'src/runtime/file-inspection-experiment.ts').read_text(encoding='utf8')
    origin=original.replace("from './","from '../../../../src/runtime/")
    expected=origin.replace('file-inspection-trial.js','file-inspection-regret-trial.js').replace(
        'inspection-experiment.v1','regret-experiment.v1')
    assert (B/'experiment.ts').read_text(encoding='utf8')==expected
    source=(B/'score_native.py').read_text(encoding='utf8')
    fixed=(B/'score_amendment.py').read_text(encoding='utf8')
    assert fixed[fixed.index('def score():'):]==source[source.index('def score():'):].replace(
        "        assert actions['static']==actions['reset']", "        equivalent_controls(k,paths,actions)")
    for name in ['counter.py','regression.py','contrast-test.mjs','score_amendment.py',
                 'contrast.mjs','review.py','decompose.py','link-test.mjs','linked.py','link-check.mjs','factorial.py']:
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
