"""Restore the B99 build in a scratch checkout and run its published acceptance."""
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile

here=Path(__file__).resolve().parent
repo=here.parents[3]
evidence=here.parent.relative_to(repo)


def verify():
    baseline=json.loads((here/'previous-binding.json').read_bytes())
    files={evidence/'phase3-batch80/protocol.json'}
    for n in (96,97,98,99):
        d=here.parent/f'phase3-batch{n}'
        files.update(map(Path,json.loads((d/'binding.json').read_bytes())))
        files.update(p.relative_to(repo) for p in d.rglob('*') if p.is_file() and '__pycache__' not in p.parts)
    files.update(p.relative_to(repo) for p in (repo/'src').rglob('*.ts'))
    files.update(map(Path,baseline))
    scratch=repo/'.verifier-tmp'
    scratch.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=scratch) as tmp, tarfile.open(here/'previous-sources.tar.gz') as archive:
        stage=Path(tmp)
        for rel in files:
            target=stage/rel
            target.resolve().relative_to(stage.resolve())
            target.parent.mkdir(parents=True,exist_ok=True)
            if rel.as_posix() in baseline:
                raw=archive.extractfile(rel.as_posix()).read()
                assert hashlib.sha256(raw).hexdigest()==baseline[rel.as_posix()]
                target.write_bytes(raw)
            else: shutil.copyfile(repo/rel,target)
        for name in ('verify-history.py','verify.py'):
            subprocess.run([sys.executable,'-B',str(stage/evidence/'phase3-batch99'/name)],cwd=stage,check=True)


if __name__=='__main__':
    if not __debug__: raise RuntimeError('assertions must be enabled')
    verify()
