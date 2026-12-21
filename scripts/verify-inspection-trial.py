"""Verify the fixed B155 trial offline. --reopen additionally repeats native file operations in temporary directories."""
from hashlib import sha256
from pathlib import Path
import json
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
HERE = ROOT / 'benchmarks/proactive/evidence-upgrade/phase3-batch155'


def required():
    files = {p for p in HERE.rglob('*') if p.is_file() and '__pycache__' not in p.parts
             and p != HERE / 'binding.json'}
    files.update(ROOT / p for p in json.loads((HERE / 'freeze.json').read_bytes()))
    files.update(ROOT / 'src/runtime' / f'file-inspection-{name}.ts'
                 for name in ('experiment', 'trial', 'contrast', 'review'))
    files.update([Path(__file__).resolve(), ROOT / 'docs/inspection-trial-batch155.md',
                  ROOT / 'docs/frontier-research-design-2026-12-16.md'])
    for i in range(125, 155):
        folder = HERE.parent / f'phase3-batch{i}'
        if (folder / 'protocol.json').is_file():
            files.add(folder / 'protocol.json')
        if 128 <= i <= 138 or 145 <= i <= 154:
            files.update(folder.glob('meta-*.json'))
            files.update(folder.glob('source-*/snapshots.json'))
            files.update(folder / name for name in ('binding.json', 'inputs.json') if (folder / name).is_file())
    return {p.resolve().relative_to(ROOT).as_posix() for p in files}


def digest(name):
    path = ROOT / name
    data = path.read_bytes()
    if HERE not in path.parents and path.suffix in {'.json', '.ts', '.py', '.mjs', '.md', '.sha256'}:
        data = data.replace(b'\r\n', b'\n')
    return sha256(data).hexdigest()


def verify(reopen):
    manifest = json.loads((HERE / 'binding.json').read_bytes())
    assert set(manifest) == required(), 'missing or unexpected artifacts'
    for name, expected in manifest.items():
        assert digest(name) == expected, name
    print('Verified', len(manifest), 'bindings. Checking types and semantics.', flush=True)
    subprocess.run(['node', 'node_modules/typescript/bin/tsc', '--noEmit', '--pretty', 'false'],
                   cwd=ROOT, check=True)
    steps = ['../phase3-batch139/corpus.py', 'counter.mjs', 'isolation.mjs', 'crash.mjs',
             'grade.py', 'faults.py', 'contrast.mjs', 'links.py', 'review.py',
             'sensitivity.mjs', 'review.mjs', 'certify.py']
    if reopen:
        steps.append('restore.mjs')
    for name in steps:
        print('Checking', name, flush=True)
        command = ['node', '--import', 'tsx'] if name.endswith('.mjs') else [sys.executable, '-B']
        subprocess.run([*command, str(HERE / name)], cwd=ROOT, check=True)
    print('Reproduced the fixed trial, including its inconclusive primary result. No promotion.')


if __name__ == '__main__':
    if not __debug__ or sys.argv[1:] not in ([], ['--reopen']):
        raise SystemExit('Run without -O. Optional flag --reopen')
    verify('--reopen' in sys.argv)

