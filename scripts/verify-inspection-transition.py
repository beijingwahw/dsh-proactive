"""B170. Offline only. No network, substitute actions or new entropy."""
from hashlib import sha256
from pathlib import Path
import subprocess
import json
import sys

ROOT=Path(__file__).resolve().parents[1]
BASE=ROOT/'benchmarks/proactive/evidence-upgrade'
B=BASE/'phase3-batch170'
FREEZE='ac983231207723e47bb4ecca8e04c30bca4fe7036bdd8a4a5051e7a6fa31398e'
BINDING='4604884d0b315ae6e1f07c8f65eff27160d3f8db488d14213bfdab654ca1e7b3'


def digest(p):
    raw=p.read_bytes()
    if BASE not in p.parents:raw=raw.replace(b'\r\n',b'\n')
    return sha256(raw).hexdigest()


def manifest():
    assert digest(B/'freeze.json')==FREEZE
    original=json.loads((B/'freeze.json').read_bytes())
    for name,h in original.items():
        assert digest(ROOT/name)==h,name
    paths={p for p in B.rglob('*') if p.is_file() and p!=B/'binding.json' and '__pycache__' not in p.parts}
    paths.add(ROOT/'docs/inspection-transition-batch170.md')
    return {**original,**{p.relative_to(ROOT).as_posix():digest(p) for p in sorted(paths)}}


def main():
    assert digest(B/'binding.json')==BINDING
    pins=manifest()
    assert pins==json.loads((B/'binding.json').read_bytes())
    print('Checked',len(pins),'bindings. Recomputing.',flush=True)
    def run(*args):
        subprocess.run(args,check=True,cwd=ROOT)
    tsc=['node','node_modules/typescript/bin/tsc','--noEmit','--pretty','false']
    run(*tsc)
    run(*tsc,'--ignoreConfig','--strict','--skipLibCheck','--target','ES2022',
        '--module','ESNext','--moduleResolution','bundler','--types','node',B/'experiment.ts')
    run('node','--import','tsx',B/'regression.mjs')
    for name in ('development','score','adversarial','followup','mechanism','factorial'):
        run(sys.executable,'-B',B/(name+'.py'))
    if '--reopen' in sys.argv:run('node','--import','tsx',B/'restore.mjs')
    print('B170 semantic verification passed. No deployment.')


if __name__=='__main__':
    if not __debug__ or sys.argv[1:] not in ([],['--reopen']):
        raise SystemExit('Enable assertions. Optional --reopen')
    main()
