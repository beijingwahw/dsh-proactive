"""Check delivery identity, then re-observe recovery and independently score the receipts."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys

here = Path(__file__).resolve().parent
repo = here.parents[3]
prior = here.parent / 'phase3-batch98'


def recorded(command, name):
    actual = json.loads(subprocess.check_output(command, cwd=repo))
    assert actual == json.loads((here / name).read_bytes()), name


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('assertions must be enabled')
    for name, digest in json.loads((here / 'binding.json').read_bytes()).items():
        assert hashlib.sha256((repo / name).read_bytes()).hexdigest() == digest, name
    python = [sys.executable, '-B']
    subprocess.run(['node', '--import', 'tsx', 'scripts/verify-gateway-settlement.mjs'], cwd=repo, check=True)
    recorded([*python, here / 'compare-recovery.py'], 'recovery-comparison.json')
    subprocess.run([*python, prior / 'verify.py', here / 'replay'], cwd=repo, check=True)
    recorded([*python, prior / 'compare.py', prior, here / 'replay'], 'replay-comparison.json')
    print('passed current build, paired crash outcomes and all three scored release-review arms')
