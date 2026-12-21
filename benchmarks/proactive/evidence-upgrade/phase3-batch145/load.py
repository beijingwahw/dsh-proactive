import sys,json,hashlib
from pathlib import Path
from policy import HERE,native

archive=native.module('b145_archive',HERE/'data.py')
FREEZE='eea2910ef1c2af63cffe04b6067ba0bdcfe17a7e1bc89587dec46018be1880d2'

def load():
    if not __debug__:raise RuntimeError('enable assertions')
    h=native.sha
    freeze=(HERE/'freeze.json').read_bytes()
    assert h(freeze)==FREEZE
    for name,digest in json.loads(freeze).items():
        raw=(HERE.parents[3]/name).read_bytes()
        assert digest in {h(raw),h(raw.replace(b'\r\n',b'\n'))},name
    spec=archive.spec()
    old=set()
    for n in range(125,143):
        p=HERE.parent/f'phase3-batch{n}'/'protocol.json'
        if p.exists():
            old.update(s['repo'].lower() for s in json.loads(p.read_bytes()).get('sources',[]) if isinstance(s,dict) and 'repo' in s)
    old.update(s['repo'].lower() for s in json.loads((HERE.parent/'phase3-batch139'/'corpus.json').read_bytes()))
    assert len({s['repo'].lower() for s in spec['sources']}-old)==8
    raw=(HERE/'inputs.json').read_bytes()
    data=json.loads(raw)
    assert data==archive.materialize() and len(data['cases'])==4*len(data['eligible'])
    return data,spec,h(raw)

if __name__=='__main__':
    data,spec,key=load()
    print(len(data['cases']),key)
