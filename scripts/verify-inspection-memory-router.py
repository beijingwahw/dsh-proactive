"""B171. Rebuild the archived routes, then independently rescore every decision."""
from hashlib import sha256
from pathlib import Path
import json,subprocess,sys

ROOT=Path(__file__).resolve().parents[1]
BASE=ROOT/'benchmarks/proactive/evidence-upgrade'
PREVIOUS=BASE/'phase3-batch170'
HERE=BASE/'phase3-batch171'
PIN='3899ef7e2814088f9d8126ae09b08664c4bd6fa75973fb80245cb69192226e4b'


def digest(p):
    raw=p.read_bytes()
    return sha256(raw if BASE in p.parents else raw.replace(b'\r\n',b'\n')).hexdigest()


def manifest():
    pins=PREVIOUS/'binding.json'
    assert digest(pins)=='4604884d0b315ae6e1f07c8f65eff27160d3f8db488d14213bfdab654ca1e7b3'
    for name,h in json.loads(pins.read_bytes()).items():
        assert digest(ROOT/name)==h,name
    files={p for p in HERE.rglob('*') if p.is_file() and '__pycache__' not in p.parts and p!=HERE/'binding.json'}
    files.update([pins,ROOT/'docs/inspection-memory-router-batch171.md',ROOT/'src/runtime/file-inspection-memory-router.ts'])
    return {p.relative_to(ROOT).as_posix():digest(p) for p in sorted(files)}


def verify():
    binding=HERE/'binding.json'
    assert digest(binding)==PIN and json.loads(binding.read_bytes())==manifest()
    def run(*args):subprocess.run(args,cwd=ROOT,check=True)
    run('node','node_modules/typescript/bin/tsc','--noEmit','--pretty','false')
    run('node','--import','tsx',HERE/'regression.mjs')
    for name in ('record','score_router','diagnose'):run(sys.executable,'-B',HERE/(name+'.py'))
    print('B171 predictions, scores, action and recovery checks passed. Research replay only.')


if __name__=='__main__':
    if not __debug__ or sys.argv[1:]:raise SystemExit('enable assertions')
    verify()
