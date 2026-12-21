"""Replay the B100 and earlier acceptances against their own source and build objects."""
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


def verify(delivery=here, previous=100):
    baseline=json.loads((delivery/'previous-binding.json').read_bytes())
    files=set(map(Path,baseline))
    files.update(p.relative_to(repo) for p in (repo/'src').rglob('*.ts'))
    for batch in range(96,previous+1):
        directory=delivery.parent/f'phase3-batch{batch}'
        files.update(p.relative_to(repo) for p in directory.rglob('*') if p.is_file() and '__pycache__' not in p.parts)
        files.update(map(Path,json.loads((directory/'binding.json').read_bytes())))
    temp=repo/'.verifier-tmp';temp.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=temp) as scratch, tarfile.open(delivery/'previous-sources.tar.gz') as archive:
        stage=Path(scratch)
        for rel in files:
            target=stage/rel;target.resolve().relative_to(stage.resolve())
            target.parent.mkdir(exist_ok=True,parents=True)
            key=rel.as_posix()
            if key in baseline:
                raw=archive.extractfile(key).read()
                assert hashlib.sha256(raw).hexdigest()==baseline[key],key
                target.write_bytes(raw)
            else: shutil.copyfile(repo/rel,target)
        old=stage/delivery.parent.relative_to(repo)/f'phase3-batch{previous}'
        for script in ('verify.py','verify-history.py'):
            subprocess.run([sys.executable,'-B',str(old/script)],cwd=stage,check=True)


if __name__=='__main__':
    if not __debug__: raise RuntimeError('assertions must be enabled')
    verify()
