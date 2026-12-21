"""Local pins before source measurement reads. No external timestamp."""
import json
from pathlib import Path
from hashlib import sha256
HERE=Path(__file__).resolve().parent
BASE=HERE.parent
ROOT=HERE.parents[3]


def digest(p):
    raw=p.read_bytes()
    if BASE not in p.parents:raw=raw.replace(b'\r\n',b'\n')
    return sha256(raw).hexdigest()


def freeze():
    assert not list(HERE.glob('source-*')) and not (HERE/'inputs.json').exists()
    assert not (HERE/'traces').exists()
    assert digest(HERE/'protocol.json')=='735ff3aa09155d9eaa93df05bff5be2cd7f91dc778aee6f10e170b2f06ea8f4c'
    paths={p for p in HERE.rglob('*') if p.is_file() and '__pycache__' not in p.parts}
    for b,h in [(170,'4604884d0b315ae6e1f07c8f65eff27160d3f8db488d14213bfdab654ca1e7b3'),
                (171,'3899ef7e2814088f9d8126ae09b08664c4bd6fa75973fb80245cb69192226e4b')]:
        f=BASE/f'phase3-batch{b}/binding.json'
        assert digest(f)==h
        paths.add(f)
        for name,key in json.loads(f.read_bytes()).items():
            assert digest(ROOT/name)==key,name
            paths.add(ROOT/name)
    paths.update((ROOT/'src').rglob('*.ts'))
    pins={p.relative_to(ROOT).as_posix():digest(p) for p in sorted(paths)}
    path=HERE/'freeze.json'
    with path.open('x',encoding='utf8',newline='\n') as f:json.dump(pins,f,indent=2)
    print('Local freeze',len(pins),digest(path))


if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    freeze()
