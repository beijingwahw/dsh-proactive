"""Repeat B94 without policy or scorer changes; substitute the two predeclared untouched cohorts."""
import argparse
import importlib.util
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

here=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('equality_frozen',here.parent/'phase3-batch94/study.py')
legacy=importlib.util.module_from_spec(spec);spec.loader.exec_module(legacy)
digest='536e2233ab4769a9efe61e9acca1df65ae6435867d76cf673c29d757a379d4cd'
old='4a2216e7bc004b71972a0539b25847991ba9801ab875e565b2a63ac4cddbb898'


def stage(root):
    dest=legacy.stage(root)
    assert legacy.sha((here/'protocol.json').read_bytes())==digest
    for name in ('protocol.json','inputs.json.gz','cohort.py'):
        shutil.copyfile(here/name,dest/name)
    shutil.copyfile(here/'study.py',dest/'replication-study.py')
    registries=dest/'registries'
    assert registries.resolve().is_relative_to(root.resolve())
    for f in registries.iterdir():
        assert f.is_file() and f.name.endswith('.json.gz')
        f.unlink()
    shutil.copytree(here/'registries',registries,dirs_exist_ok=True)
    f=dest/'run.mjs';s=legacy.replace(f.read_text(encoding='utf8'),old,digest)
    s=legacy.replace(s,"'marginal-study.py',","'marginal-study.py','replication-study.py',")
    f.write_bytes(s.encode())
    return dest


if __name__=='__main__':
    ap=argparse.ArgumentParser();ap.add_argument('mode',choices=['bind','run','score','compare'])
    ap.add_argument('--runs',type=Path,default=here/'runs');ap.add_argument('--repeat',type=Path);ap.add_argument('--uninterrupted',action='store_true')
    args=ap.parse_args()
    with tempfile.TemporaryDirectory(dir=legacy.repo/'.verifier-tmp',prefix='replicated-price-') as work:
        dest=stage(Path(work));runs=args.runs.resolve()
        subprocess.run(['node','--import','tsx','run.mjs','--bind'],cwd=dest,check=True)
        raw=(dest/'binding.json').read_bytes()
        if args.mode=='bind':
            with (here/'binding.json').open('xb') as f:f.write(raw)
            sys.exit(0)
        assert raw==(here/'binding.json').read_bytes()
        if args.mode=='run':
            cmd=['node','--import','tsx','run.mjs',runs]
            if args.uninterrupted:cmd+=['--uninterrupted']
        elif args.mode=='score':
            output=here/'results.json' if runs==here/'runs' else runs/'metrics.json'
            cmd=[sys.executable,'-B','grade.py',runs,output]
        else:
            if not args.repeat:ap.error('compare requires --repeat')
            cmd=[sys.executable,'-B','compare.py',runs,args.repeat.resolve()]
        subprocess.run(cmd,cwd=dest,check=True)
