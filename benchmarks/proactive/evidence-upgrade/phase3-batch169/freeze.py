"""Single-use, before downloading source measurements."""
from hashlib import sha256
from pathlib import Path
import json

HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[3]


def digest(p):
    raw=p.read_bytes()
    if HERE.parent not in p.parents:raw=raw.replace(b'\r\n',b'\n')
    return sha256(raw).hexdigest()


def freeze():
    assert not list(HERE.glob('source-*')) and not (HERE/'inputs.json').exists()
    assert not (HERE/'traces').exists()
    assert digest(HERE/'protocol.json')=='4644ce5659f9e09f8bb8c02166df640229a32e7722df2e9fc6fb691660cc969e'
    paths={p for p in HERE.rglob('*') if p.is_file() and '__pycache__' not in p.parts}
    paths.update((ROOT/'src').rglob('*.ts'))
    paths.update(ROOT/name for name in ('package.json','tsconfig.json'))
    for batch in range(125,169):
        folder=HERE.parent/f'phase3-batch{batch}'
        for pattern in ['*.py','meta-*.json','protocol.json','prior.json','corpus.json','source-*/snapshots.json']:
            paths.update(folder.glob(pattern))
    manifest={p.relative_to(ROOT).as_posix():digest(p) for p in sorted(paths)}
    with (HERE/'freeze.json').open('x',encoding='utf8',newline='\n') as out:
        json.dump(manifest,out,indent=2)
    print('Frozen',len(paths),digest(HERE/'freeze.json'))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    freeze()
