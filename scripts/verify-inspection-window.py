"""Validate B169 registration, evidence, numerical oracles and optional journal recovery."""
from hashlib import sha256
import gzip
import json
from pathlib import Path
import subprocess
import sys

ROOT=Path(__file__).resolve().parents[1]
BASE=ROOT/'benchmarks/proactive/evidence-upgrade'
B=BASE/'phase3-batch169'
FREEZE='e81a3d3169f632a578a8cdb6f96897e4460982a4371e4d154a9763e166187ee6'
BINDING='023069f7783e1bf867ce63a02606750272d414e933160736f80d9829e7a3c829'


def digest(path):
    raw=path.read_bytes()
    if BASE not in path.parents:raw=raw.replace(b'\r\n',b'\n')
    return sha256(raw).hexdigest()


def manifest():
    assert digest(B/'freeze.json')==FREEZE
    frozen=json.loads((B/'freeze.json').read_bytes())
    for name,h in frozen.items():
        assert digest(ROOT/name)==h,name
    paths={p for p in B.rglob('*') if p.is_file() and p!=B/'binding.json' and '__pycache__' not in p.parts}
    for n in (155,156,158,159,160,162,163,164,165,166,167,168):
        paths.add(BASE/f'phase3-batch{n}/inputs.json')
    prev=BASE/'phase3-batch168'
    paths.update([prev/'binding.json',prev/'native.json',ROOT/'docs/inspection-window-batch169.md'])
    paths.update((prev/'delayed/traces').glob('*-delay-*.json.gz'))
    paths.update(ROOT/'scripts'/s for s in ('inspection_history.py','verify-inspection-option.py','verify-inspection-factorial.py'))
    return {**frozen,**{p.relative_to(ROOT).as_posix():digest(p) for p in sorted(paths)}}


def verify():
    assert digest(B/'binding.json')==BINDING
    pins=manifest()
    assert pins==json.loads((B/'binding.json').read_bytes())
    print('Registered and verified',len(pins),'files',flush=True)
    def run(*args):
        subprocess.run(args,cwd=ROOT,check=True)
    tsc=['node','node_modules/typescript/bin/tsc','--noEmit','--pretty','false']
    run(*tsc)
    run(*tsc,'--ignoreConfig','--strict','--skipLibCheck','--target','ES2022',
        '--module','ESNext','--moduleResolution','bundler','--types','node',B/'experiment.ts',
        ROOT/'src/runtime/file-inspection-option-controller.ts')
    js=['node','--import','tsx']
    for script in ['counter','regression','repricing']:run(*js,B/(script+'.mjs'))
    for script in ['development','score_window','tamper','attribution','replay']:
        run(sys.executable,'-B',B/(script+'.py'))
    if '--history' in sys.argv:
        raw=subprocess.check_output([*js,B/'replay.mjs'],cwd=ROOT)
        assert raw.splitlines()==gzip.decompress((B/'replay.jsonl.gz').read_bytes()).splitlines()
        print('Reproduced all archived paths',flush=True)
    if '--reopen' in sys.argv:run(*js,B/'restore.mjs')
    print('B169 checks passed. No policy promotion.')


if __name__=='__main__':
    if not __debug__ or set(sys.argv[1:])-{'--history','--reopen'}:
        raise SystemExit('Enable assertions. Optional --history --reopen')
    verify()
