"""Run the originally registered checks against their original source versions."""
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
BASE = ROOT / 'benchmarks/proactive/evidence-upgrade'
ARCHIVE = BASE / 'phase3-batch169/legacy'
PINS = {
    167: 'dc2e992fa3178ff0081dff29141f07548b47cd9d37322a9577c1d5dac1e98665',
    168: '3a6bcb8f1fd4f4efe7a380254c1538ac95516657998e6166c7268faa7694dd09',
}


def verify_history(batch):
    if not __debug__ or sys.argv[1:] not in ([], ['--reopen']):
        raise SystemExit('Enable assertions. Optional flag --reopen')
    manifest = BASE / f'phase3-batch{batch}/binding.json'
    assert sha256(manifest.read_bytes()).hexdigest() == PINS[batch]
    verifier = 'scripts/verify-inspection-' + ('factorial' if batch == 167 else 'option') + '.py'
    replacements = {
        verifier: ARCHIVE / (Path(verifier).name + '.txt'),
        'src/runtime/file-inspection-factorial.ts': ARCHIVE / (
            'factorial-167.ts.txt' if batch == 167 else 'file-inspection-factorial.ts.txt'),
    }
    if batch == 168:
        replacements['src/runtime/file-inspection-option-controller.ts'] = ARCHIVE / 'file-inspection-option-controller.ts.txt'
    # Build a private read-only-input replay tree. Never swap the live files.
    with TemporaryDirectory(prefix='inspection-history-', dir=ROOT) as folder:
        root = Path(folder)
        paths = set(json.loads(manifest.read_bytes()))
        paths.update(p.relative_to(ROOT).as_posix() for p in manifest.parent.rglob('*')
                     if p.is_file() and '__pycache__' not in p.parts)
        paths.update(p.relative_to(ROOT).as_posix() for p in (ROOT/'src').rglob('*') if p.is_file())
        # The B168 controller has no B167 API or journal version.
        if batch == 167:
            paths.discard('src/runtime/file-inspection-option-controller.ts')
        for i in range(125, batch):
            paths.update(p.relative_to(ROOT).as_posix() for p in (BASE/f'phase3-batch{i}').glob('meta-*.json'))
        paths.update(['package.json', 'tsconfig.json'])
        for name in sorted(paths):
            dest = root / name
            dest.parent.mkdir(exist_ok=True, parents=True)
            if name in replacements:
                dest.write_bytes(replacements[name].read_bytes())
            else:
                dest.hardlink_to(ROOT / name)
        # Node and tsc resolve ordinary packages from the parent checkout.
        tsc = root / 'node_modules/typescript/bin/tsc'
        tsc.parent.mkdir(parents=True)
        tsc.write_text("require('../../../../node_modules/typescript/lib/tsc.js')\n", encoding='utf8')
        subprocess.run([sys.executable, '-B', str(root / verifier), *sys.argv[1:]], cwd=root, check=True)
