"""Replay the frozen study in an isolated source copy, using one of its two bound runtimes."""
import argparse
import gzip
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

here=Path(__file__).resolve().parent
repo=here.parents[3]
parser=argparse.ArgumentParser()
parser.add_argument("output",type=Path)
parser.add_argument("--repaired",action="store_true")
parser.add_argument("--previous",action="store_true",help="replay batch 79 with its pinned pre-repair ledger")
args=parser.parse_args()
output=args.output.resolve()
if output.exists() and any(output.iterdir()):
    parser.error("use an empty output directory")
if args.previous and args.repaired:
    parser.error("the previous study requires its registered ledger")
source=here.parent/"phase3-batch79" if args.previous else here
binding_file=source/("run-binding.json" if args.previous else "repaired-binding.json" if args.repaired else "binding.json")
digest="e47ab8f71fac1e9e8956de588fccbbec483ed86a8825d64f82d500eb8b4763b9" if args.repaired else "45c1ca4393f0db40dd5792d3794b96eb30884193314e31e36d752ca63194b271"
if args.previous:
    digest="7c3a0d9d0ca13e7054e96575d78bb40d417b250ee7118936911722b26d1d2479"
assert hashlib.sha256(binding_file.read_bytes()).hexdigest()==digest
binding=json.loads(binding_file.read_bytes())
scratch=repo/".verifier-tmp"
scratch.mkdir(exist_ok=True)
with tempfile.TemporaryDirectory(prefix="revision-replay-",dir=scratch) as folder:
    root=Path(folder)
    for name in ("package.json","tsconfig.json"):
        shutil.copyfile(repo/name,root/name)
    shutil.copytree(repo/"src",root/"src")
    study=root/source.relative_to(repo)
    study.mkdir(parents=True)
    for name in binding:
        if not name.startswith("../"):
            (study/name).parent.mkdir(parents=True,exist_ok=True)
            shutil.copyfile(source/name,study/name)
    if args.previous:
        for panel in json.loads((source/"protocol.json").read_bytes())["panels"]:
            dest=study.parent/panel["file"]
            dest.parent.mkdir(parents=True,exist_ok=True)
            shutil.copyfile(source.parent/panel["file"],dest)
    if not args.repaired:
        (root/"src/runtime/counterfactual-decision-ledger.ts").write_bytes(gzip.decompress((here/"registered-ledger.ts.gz").read_bytes()))
    for name,want in binding.items():
        assert hashlib.sha256((study/name).read_bytes()).hexdigest()==want,name
    shutil.copyfile(binding_file,study/("run-binding.json" if args.previous else "binding.json"))
    subprocess.run(["node",str(study/"run.mjs"),str(output)],cwd=root,check=True)
