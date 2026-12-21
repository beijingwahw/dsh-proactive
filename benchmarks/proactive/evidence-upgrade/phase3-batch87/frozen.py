"""Run the original bound research entry in an isolated tree after a live ledger upgrade."""
import argparse
import gzip
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

here=Path(__file__).resolve().parent
repo=here.parents[3]
p=argparse.ArgumentParser()
p.add_argument('batch',type=int,choices=[80,82,83,84,85,86,88])
p.add_argument('script',help='original study-local Python or ESM entry')
p.add_argument('args',nargs=argparse.REMAINDER,help='use absolute paths for saved output or additional runs')
args=p.parse_args()
source=here.parent/f'phase3-batch{args.batch}'
script=Path(args.script)
if script.name!=args.script or script.suffix not in {'.py','.mjs'} or not (source/script).is_file():
    p.error('expected an existing study-local Python or ESM entry')
scratch=repo/'.verifier-tmp'
scratch.mkdir(exist_ok=True)
with tempfile.TemporaryDirectory(prefix='frozen-ledger-',dir=scratch) as tmp:
    root=Path(tmp)
    deps={80:{80},82:{80,82},83:{80,82,83},84:{80,82,83,84},85:{80,82,83,85},86:{80,86},88:{80,86,88}}[args.batch]
    for n in sorted(deps):
        folder=here.parent/f'phase3-batch{n}'
        shutil.copytree(folder,root/folder.relative_to(repo),ignore=shutil.ignore_patterns('__pycache__'))
    benchmark=repo/'benchmarks/proactive/decision-headroom.py'
    shutil.copyfile(benchmark,root/benchmark.relative_to(repo))
    if args.batch==80:
        bindings=[source/('repaired-binding.json' if '--repaired' in args.args else 'binding.json')]
    elif args.batch==88:
        bindings=[source/'binding.json']
    else:
        bindings=[here.parent/f'phase3-batch{n}'/'binding.json' for n in sorted(deps-{80})]
    copied={}
    for binding in bindings:
        for file,want in json.loads(binding.read_bytes()).items():
            original=(binding.parent/file).resolve()
            dest=root/original.relative_to(repo)
            if original in copied:
                assert copied[original]==want,original
                continue
            raw=original.read_bytes()
            if hashlib.sha256(raw).hexdigest()!=want:
                if original==repo/'src/runtime/operation-ledger.ts':
                    raw=gzip.decompress((here/'operation-ledger.before.ts.gz').read_bytes())
                elif original==repo/'src/runtime/release-triage.ts':
                    raw=gzip.decompress((here.parent/'phase3-batch89/release-triage.before.ts.gz').read_bytes())
                elif original==repo/'src/runtime/counterfactual-decision-ledger.ts':
                    raw=gzip.decompress((here.parent/'phase3-batch80/registered-ledger.ts.gz').read_bytes())
            assert hashlib.sha256(raw).hexdigest()==want,original
            dest.parent.mkdir(parents=True,exist_ok=True)
            dest.write_bytes(raw)
            copied[original]=want
    study=root/source.relative_to(repo)
    cmd=['node'] if script.suffix=='.mjs' else [sys.executable,'-B']
    # TypeScript source imports used by mechanism.mjs need the same loader as the live regression.
    if script.suffix=='.mjs':cmd.extend(['--import','tsx'])
    subprocess.run([*cmd,str(study/script),*args.args],cwd=root,check=True)
