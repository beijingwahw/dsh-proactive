"""Run the original B96 through B132 graders against their own archived versions."""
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
    files = {evidence / 'phase3-batch80/protocol.json'}
    files.update(p.relative_to(repo) for p in (repo / 'src').rglob('*.ts'))
    first=132 if sys.argv[1:]==['--previous'] else 96
    for batch in range(first, 134):
        directory = here.parent / f'phase3-batch{batch}'
        if batch < 133:
            files.update(p.relative_to(repo) for p in directory.rglob('*') if p.is_file() and '__pycache__' not in p.parts)
            files.update(map(Path, json.loads((directory / 'binding.json').read_bytes())))
        if batch >= 99:
            files.update(map(Path, json.loads((directory / 'previous-binding.json').read_bytes())))
    temp = repo / '.verifier-tmp'
    temp.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=temp) as scratch:
        stage = Path(scratch)
        for rel in files:
            target = stage / rel
            target.resolve().relative_to(stage)
            target.parent.mkdir(exist_ok=True, parents=True)
            shutil.copyfile(repo / rel, target)
        # Each delta restores the immediate predecessor. Keeping the checkout
        # shallow also keeps Python module imports within Windows path limits.
        for batch in range(132, max(first-1,97), -1):
            delta = here if batch == 132 else stage / evidence / f'phase3-batch{batch + 1}'
            originals = json.loads((delta / 'previous-binding.json').read_bytes())
            with tarfile.open(delta / 'previous-sources.tar.gz') as archive:
                for name, digest in originals.items():
                    target = stage / name
                    target.resolve().relative_to(stage)
                    raw = archive.extractfile(name).read()
                    assert hashlib.sha256(raw).hexdigest() == digest, name
                    target.write_bytes(raw)
            verifier = stage / evidence / f'phase3-batch{batch}' / 'verify.py'
            subprocess.run([sys.executable, '-B', str(verifier)], cwd=stage, check=True)
        if first==96:subprocess.run([sys.executable, '-B', str(stage / evidence / 'phase3-batch97/audit-delivery.py')], cwd=stage, check=True)


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('enable assertions for acceptance')
    assert sys.argv[1:] in ([],['--previous'])
    verify()
