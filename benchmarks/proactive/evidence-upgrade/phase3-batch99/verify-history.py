"""Run the original revision-bound graders against their original build and data."""
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile


def verify():
    here = Path(__file__).resolve().parent
    repo = here.parents[3]
    evidence = here.parent.relative_to(repo)
    previous = json.loads((here / 'previous-binding.json').read_bytes())
    files = {evidence / 'phase3-batch80/protocol.json', Path('src/runtime/selective-release-review.ts')}
    for batch in (96, 97, 98):
        directory = here.parent / f'phase3-batch{batch}'
        files.update(Path(name) for name in json.loads((directory / 'binding.json').read_bytes()))
        files.update(file.relative_to(repo) for file in directory.rglob('*')
                     if file.is_file() and '__pycache__' not in file.parts)
    files.update(map(Path, previous))
    scratch = repo / '.verifier-tmp'
    scratch.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=scratch) as tmp, tarfile.open(here / 'previous-sources.tar.gz') as archive:
        stage = Path(tmp)
        for rel in files:
            target = stage / rel
            target.resolve().relative_to(stage.resolve())
            target.parent.mkdir(parents=True, exist_ok=True)
            key = rel.as_posix()
            if key in previous:
                content = archive.extractfile(key).read()
                assert hashlib.sha256(content).hexdigest() == previous[key], key
                target.write_bytes(content)
            else:
                shutil.copyfile(repo / rel, target)
        for verifier in ('phase3-batch97/audit-delivery.py', 'phase3-batch98/verify.py'):
            subprocess.run([sys.executable, '-B', str(stage / evidence / verifier)], cwd=stage, check=True)


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('assertions must be enabled')
    verify()
