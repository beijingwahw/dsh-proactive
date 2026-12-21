"""B172 native evidence and two-date partial identification."""
from hashlib import sha256
from pathlib import Path
import json,subprocess,sys

ROOT=Path(__file__).resolve().parents[1]
BASE=ROOT/'benchmarks/proactive/evidence-upgrade'
HERE=BASE/'phase3-batch172'
PIN='9830cc4f59f3d262fa4ae62d29e753a6ee4bd51b25b31dc2ca9c3b3ef3e886ef'
FREEZE='def7360a2841c6305251d30b4e8392748bd292945dd4ec2b89373e1641965bfa'
AMENDMENT='a694aa29b0ec171553fef7a3c47105bf907f76a1da0e513f0474cd2d10b1dc86'


def digest(p):
    raw=p.read_bytes()
    return sha256(raw if BASE in p.parents else raw.replace(b'\r\n',b'\n')).hexdigest()


def manifest():
    assert digest(HERE/'freeze.json')==FREEZE and digest(HERE/'amendment.json')==AMENDMENT
    frozen=json.loads((HERE/'freeze.json').read_bytes())
    amendment=json.loads((HERE/'amendment.json').read_bytes())
    original=HERE/'score_excursion.py.frozen'
    current=HERE/'score_excursion.py'
    assert digest(original)==amendment['original']==frozen[current.relative_to(ROOT).as_posix()]
    assert digest(current)==amendment['amended']
    raw=original.read_bytes().replace(b'first=dict(day=i',b'opening_record=dict(day=i')
    assert raw.replace(b'**first,close=',b'**opening_record,close=')==current.read_bytes()
    for name,h in frozen.items():
        if ROOT/name!=current:assert digest(ROOT/name)==h,name
    paths={p for p in HERE.rglob('*') if p.is_file() and '__pycache__' not in p.parts and p!=HERE/'binding.json'}
    paths.add(ROOT/'docs/inspection-excursion-batch172.md')
    return {**frozen,**{p.relative_to(ROOT).as_posix():digest(p) for p in sorted(paths)}}


def verify():
    binding=HERE/'binding.json'
    assert digest(binding)==PIN and json.loads(binding.read_bytes())==manifest()
    def run(*args):subprocess.run(args,cwd=ROOT,check=True)
    tsc=['node','node_modules/typescript/bin/tsc','--noEmit','--pretty','false']
    run(*tsc)
    run(*tsc,'--ignoreConfig','--strict','--skipLibCheck','--target','ES2022',
        '--module','ESNext','--moduleResolution','bundler','--types','node',HERE/'experiment.ts')
    run(sys.executable,'-B',HERE/'counter.py')
    for script in ('regression','stress'):
        run('node','--import','tsx',HERE/(script+'.mjs'))
    for name in ('development','score_excursion','tamper','frontier'):
        run(sys.executable,'-B',HERE/(name+'.py'))
    if '--reopen' in sys.argv:run('node','--import','tsx',HERE/'restore.mjs')
    print('B172 verified. No deployment.')


if __name__=='__main__':
    if not __debug__ or sys.argv[1:] not in ([],['--reopen']):
        raise SystemExit('Enable assertions. Optional --reopen')
    verify()
