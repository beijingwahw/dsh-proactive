"""Restore the previous long-horizon sources and evidence, preserving exact bytes."""
import argparse
import gzip
import hashlib
import json
import os
from pathlib import Path
import tempfile

here = Path(__file__).resolve().parent
parser = argparse.ArgumentParser()
parser.add_argument("--root", type=Path, default=here.parents[3])
parser.add_argument("--apply", action="store_true")
args = parser.parse_args()
root = args.root.resolve()
manifest = json.loads((here / "verification.json").read_bytes())
current = manifest["current"]
old = json.loads(gzip.decompress((here / "long-horizon-report.json.v1.gz").read_bytes()))
bench = "benchmarks/proactive/"
sources = current["reportSources"]
sha = lambda raw: hashlib.sha256(raw).hexdigest()
plan = []
for name,archive,new_digest,old_digest in [
    (bench+"long-horizon-report.json","long-horizon-report.json.v1.gz",current["reportSha256"],manifest["baseline"]["reportSha256"]),
    (bench+"long-horizon-trajectories.json.gz","long-horizon-trajectories.v1.json.gz",current["trajectoryFileSha256"],manifest["baseline"]["originalTrajectoryFileSha256"]),
    (bench+"long-horizon.mjs","long-horizon.mjs.v1.gz",sources[bench+"long-horizon.mjs"],old["freeze"]["codeHashes"][bench+"long-horizon.mjs"]),
    ("scripts/verify-long-horizon.mjs","verify-long-horizon.mjs.v1.gz",sources["scripts/verify-long-horizon.mjs"],old["freeze"]["codeHashes"]["scripts/verify-long-horizon.mjs"]),
    (bench+"long-horizon-cases.mjs",None,sources[bench+"long-horizon-cases.mjs"],None),
    (bench+"long-horizon-score.mjs",None,sources[bench+"long-horizon-score.mjs"],None),
]:
    target = root/name
    if target.resolve() != target or not target.parent.is_dir():
        raise ValueError("unexpected restore target "+name)
    actual = sha(target.read_bytes()) if target.exists() else None
    if actual not in (old_digest,new_digest):
        raise ValueError("unrecognized local changes in "+name)
    contents = None
    if archive:
        contents = (here/archive).read_bytes()
        if archive.endswith(".v1.gz"):
            contents = gzip.decompress(contents)
        if sha(contents) != old_digest:
            raise ValueError("archive differs from the original "+name)
    if actual != old_digest:
        plan.append((target,contents))
if args.apply:
    for target,contents in plan:
        if contents is None:
            target.unlink()
            continue
        with tempfile.NamedTemporaryFile(dir=target.parent,delete=False) as f:
            temporary = Path(f.name)
            try:
                f.write(contents)
            except BaseException:
                f.close()
                temporary.unlink(missing_ok=True)
                raise
        try:
            os.replace(temporary,target)
        finally:
            temporary.unlink(missing_ok=True)
print(("restored" if args.apply else "verified")+" "+str(len(plan))+" changes to restore the original evidence and source bytes")
