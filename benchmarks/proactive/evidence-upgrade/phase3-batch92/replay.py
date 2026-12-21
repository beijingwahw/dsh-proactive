"""Replay the recorded decision process after shared runtime or template changes."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('mode',choices=['score','run','compare','mechanism'])
    parser.add_argument('--runs',type=Path)
    parser.add_argument('--repeat',type=Path)
    parser.add_argument('--uninterrupted',action='store_true')
    args=parser.parse_args()
    here=Path(__file__).resolve().parent
    repo=here.parents[3]
    sha=lambda b:hashlib.sha256(b).hexdigest()
    raw=(here/'binding.json').read_bytes()
    archive=here/'recording.zip'
    assert sha(raw)=='e87e717ae8d9f1506222b2638c006df302275652d5d5acd792182f402c0b969d'
    assert sha(archive.read_bytes())=='862a5abeb6a08797af71de04e2f4c932d9ecdf23acf2af2c84141acae7bc206e'
    scratch=repo/'.verifier-tmp'
    scratch.mkdir(exist_ok=True)
    runs=(args.runs or here/'runs').resolve()
    with tempfile.TemporaryDirectory(dir=scratch,prefix='recorded-transport-') as work:
        root=Path(work)
        dest=root/here.relative_to(repo)
        with zipfile.ZipFile(archive) as saved:
            for name,digest in json.loads(raw).items():
                origin=(here/name).resolve()
                rel=origin.relative_to(repo)
                blob=origin.read_bytes() if name.startswith('registries/') or name=='inputs.json.gz' else saved.read(rel.as_posix())
                assert sha(blob)==digest,name
                target=root/rel
                target.parent.mkdir(parents=True,exist_ok=True)
                target.write_bytes(blob)
        (dest/'binding.json').write_bytes(raw)
        if args.mode=='mechanism':
            cmd=['node','--import','tsx','mechanism.mjs']
        elif args.mode=='run':
            subprocess.run([sys.executable,'-B','analysis.py','admission',here/'training',here/'admission.json','--check'],cwd=dest,check=True)
            cmd=['node','--import','tsx','run.mjs',runs]
            if args.uninterrupted:cmd+=['--uninterrupted']
        else:
            result=here/('verification.json' if args.mode=='compare' else 'results.json') if runs==here/'runs' else runs/'metrics.json'
            cmd=[sys.executable,'-B','analysis.py',args.mode,runs,result,'--training',here/'training']
            if args.mode=='compare':
                if not args.repeat:parser.error('--repeat must name the uninterrupted run')
                cmd+=['--repeat',args.repeat.resolve()]
        subprocess.run(cmd,cwd=dest,check=True)


if __name__=='__main__':main()
