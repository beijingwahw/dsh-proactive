"""Run one post-grant crash on both built plugins with the same public Cordis test."""
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile

here = Path(__file__).resolve().parent
repo = here.parents[3]
fixture = (here / 'cordis-recovery.mjs').relative_to(repo)


def run(root):
    raw = subprocess.check_output(['node', str(root / fixture), '--measure-restart'], cwd=root)
    return json.loads(raw)


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('assertions must be enabled')
    scratch = repo / '.verifier-tmp'
    scratch.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=scratch) as tmp, tarfile.open(here / 'previous-sources.tar.gz') as archive:
        stage = Path(tmp)
        bundle = archive.extractfile('dist/index.mjs').read()
        original_hash = json.loads((here / 'previous-binding.json').read_bytes())['dist/index.mjs']
        assert hashlib.sha256(bundle).hexdigest() == original_hash
        (stage / 'dist').mkdir()
        (stage / 'dist/index.mjs').write_bytes(bundle)
        for rel in (Path('package.json'), fixture, fixture.with_name('crash-after-review.mjs'),
                    (here.parent / 'phase3-batch96/cordis-host.mjs').relative_to(repo)):
            (stage / rel).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(repo / rel, stage / rel)
        before = run(stage)
    after = run(repo)
    for outcome in (before, after):
        assert outcome['checkpointBefore'] == 'in-flight'
        assert outcome['grants'] == outcome['originalOuterAttempts'] == 1
        assert outcome['chargedUnits'] == .25
    assert not before['originalResultRecovered'] and before['replayDenial'] == 'IDEMPOTENCY_CONFLICT'
    assert after['originalResultRecovered'] and after['replayDenial'] is None
    assert after['checkpointAfterStartup'] == 'tool-completed'
    print(json.dumps(dict(previous=before, current=after), indent=2))
