"""Verify the fixed B159 trial offline. --reopen also tests full SQLite recovery."""
from hashlib import sha256
from pathlib import Path
import json
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
HERE = ROOT / 'benchmarks/proactive/evidence-upgrade/phase3-batch159'


def required():
    files = {p for p in HERE.rglob('*') if p.is_file() and '__pycache__' not in p.parts
             and p != HERE / 'binding.json'}
    files.update(ROOT / p for p in json.loads((HERE / 'freeze.json').read_bytes()))
    files.update(ROOT / 'src/runtime' / f'file-inspection-{name}.ts'
                 for name in ('experiment', 'trial', 'contrast', 'design', 'design-trial', 'loss-limit', 'safe'))
    files.add(ROOT / 'src/core/off-policy-evaluation.ts')
    files.update([Path(__file__).resolve(), ROOT / 'docs/inspection-design-batch159.md'])
    for i in range(125, 159):
        folder = HERE.parent / f'phase3-batch{i}'
        if (folder / 'protocol.json').is_file():
            files.add(folder / 'protocol.json')
        if 128 <= i <= 138 or 145 <= i <= 155:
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
    assert digest(str((HERE/'freeze.json').relative_to(ROOT))) == 'eaf81ca55625f03d6b3ac584691df89e77743da249f48f0a402416202d77cbde'
    manifest = json.loads((HERE / 'binding.json').read_bytes())
    assert set(manifest) == required(), 'missing or unexpected artifacts'
    for name, expected in manifest.items():
        assert digest(name) == expected, name
    print('Verified', len(manifest), 'bindings. Checking types and semantics.', flush=True)
    subprocess.run(['node', 'node_modules/typescript/bin/tsc', '--noEmit', '--pretty', 'false'],
                   cwd=ROOT, check=True)
    subprocess.run(['node', 'node_modules/typescript/bin/tsc', '--noEmit', '--pretty', 'false',
                    '--ignoreConfig', '--strict', '--skipLibCheck', '--target', 'ES2022', '--module', 'ESNext',
                    '--moduleResolution', 'bundler', '--types', 'node', str(HERE / 'experiment.ts'),str(HERE/'guarded/experiment.ts')],
                   cwd=ROOT, check=True)
    journal = (ROOT / 'src/runtime/file-inspection-experiment.ts').read_text(encoding='utf8')
    expected = journal.replace("from './", "from '../../../../src/runtime/").replace(
        'file-inspection-trial', 'file-inspection-design-trial').replace(
        'inspection-experiment.v1', 'inspection-design-experiment.v1')
    assert (HERE/'experiment.ts').read_text(encoding='utf8').split('\n', 1)[1] == expected
    safe = expected.replace('../../../../src/', '../../../../../src/').replace(
        'file-inspection-design-trial','file-inspection-safe').replace(
        'inspection-design-experiment','inspection-safe-experiment')
    assert (HERE/'guarded/experiment.ts').read_text(encoding='utf8').split('\n',1)[1] == safe
    steps = ['../phase3-batch139/corpus.py', 'counter.py', 'regression.py', 'grade.py',
             'contrast.mjs', 'links.py', 'review.py', 'value.py', 'limit.mjs', 'loss.py', 'safe.py', 'attribution.py']
    if reopen:
        steps.extend(['restore.mjs','guarded/restore.mjs'])
    for step in steps:
        print('Checking', step, flush=True)
        name, *options = step.split()
        command = ['node', '--import', 'tsx'] if name.endswith('.mjs') else [sys.executable, '-B']
        subprocess.run([*command, str(HERE / name), *options], cwd=ROOT, check=True)
    print('Reproduced adaptive design, verified outcomes and the registered comparison. No production promotion.')


if __name__ == '__main__':
    if not __debug__ or sys.argv[1:] not in ([], ['--reopen']):
        raise SystemExit('Run without -O. Optional flag --reopen')
    verify('--reopen' in sys.argv)

