"""Recover the recording-time host, actor and independent scorer from the sealed source archive."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile

here=Path(__file__).resolve().parent
repo=here.parents[3]
sha=lambda raw:hashlib.sha256(raw).hexdigest()


def recover(root, *, with_binding=True):
    recorded=(here/'binding.json').read_bytes();archive=here/'recording.zip'
    assert sha(recorded)=='f23c79e56a89cc1b7705355edeb821d5e621a817521dde70eee2ff4f1392562f'
    assert sha(archive.read_bytes())=='39a56ee556ad17183d6f357d6abd6199c8f2c59aa9abc17d812684ce2bec46c6'
    with zipfile.ZipFile(archive) as saved:
        for file,want in json.loads(recorded).items():
            source=(here/file).resolve();rel=source.relative_to(repo)
            blob=source.read_bytes() if file.startswith('registries/') or file=='inputs.json.gz' else saved.read(rel.as_posix())
            assert sha(blob)==want,file
            target=root/rel;target.parent.mkdir(parents=True,exist_ok=True);target.write_bytes(blob)
    dest=root/here.relative_to(repo)
    if with_binding:(dest/'binding.json').write_bytes(recorded)
    return dest


if __name__=='__main__':
    ap=argparse.ArgumentParser();ap.add_argument('mode',choices=['run','score','compare','mechanism'])
    ap.add_argument('--runs',type=Path,default=here/'runs');ap.add_argument('--repeat',type=Path);ap.add_argument('--uninterrupted',action='store_true')
    args=ap.parse_args()
    tmp=repo/'.verifier-tmp';tmp.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='sealed-paid-study-',dir=tmp) as d:
        dest=recover(Path(d));runs=args.runs.resolve()
        if args.mode=='run':
            cmd=['node','--import','tsx','run.mjs',runs]
            if args.uninterrupted:cmd+=['--uninterrupted']
        elif args.mode=='mechanism':cmd=['node','--import','tsx','mechanism.mjs']
        elif args.mode=='compare':
            if not args.repeat:ap.error('compare requires --repeat')
            cmd=[sys.executable,'-B','compare.py',runs,args.repeat.resolve()]
        else:
            output=here/'results.json' if runs==here/'runs' else runs/'metrics.json'
            cmd=[sys.executable,'-B','grade.py',runs,output]
        subprocess.run(cmd,cwd=dest,check=True)
