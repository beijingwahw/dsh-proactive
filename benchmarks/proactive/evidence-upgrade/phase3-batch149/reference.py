"""Independent empirical mixture. Rebuild every forecast
from visible past observations before reading the current file outcomes."""
import json,sys,re,importlib.util
from pathlib import Path
HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[3]
BASE=HERE.parent/'phase3-batch147'
sys.path.insert(0,str(BASE))
spec=importlib.util.spec_from_file_location('previous_reference',BASE/'reference.py')
b=importlib.util.module_from_spec(spec)
spec.loader.exec_module(b)
sys.path.insert(0,str(HERE))
old,check=b.old,b.check
prior=b.module('direction_fit',HERE/'fit.py').fit()

def read(name):return json.loads((HERE/(name+'.json')).read_bytes())
def load():
    if not __debug__:raise RuntimeError('enable assertions')
    archive=b.module('trial_archive',HERE/'data.py')
    freeze=(HERE/'freeze.json').read_bytes()
    assert old.sha(freeze)=='9af4081172ccf313f54d901544682c8a83e88807cae420e87f6478dd28e0d8c5'
    for key,h in json.loads(freeze).items():
        raw=(ROOT/key).read_bytes()
        assert h in (old.sha(raw),old.sha(raw.replace(b'\r\n',b'\n'))),key
    cfg=archive.spec()
    used=set()
    for n in range(125,149):
        p=HERE.parent/f'phase3-batch{n}'/'protocol.json'
        if p.exists():used.update(s['repo'].lower() for s in json.loads(p.read_bytes()).get('sources',[]) if type(s)==dict and 'repo' in s)
    names={s['repo'].lower() for s in cfg['sources']}
    assert len(names)==len(cfg['sources']) and names.isdisjoint(used)
    training=json.loads((HERE.parent/'phase3-batch139'/'corpus.json').read_bytes())
    assert names.isdisjoint(x['repo'].lower() for x in training)
    assert prior==read('prior') and prior['hazard']==0
    data=archive.materialize()
    raw=(HERE/'inputs.json').read_bytes()
    assert data==json.loads(raw) and len(data['cases'])==len(data['eligible'])*4
    return data,cfg,old.sha(raw)

def native_hash(w):
    # Preserve the original JS encoding of floating-point predictions.
    raw='['+w['receipt']+','+w['before'][1:-1]+','+w['decision']+']'
    return old.sha(raw.encode())

def js(x):
    if isinstance(x,list):return '['+','.join(map(js,x))+']'
    if isinstance(x,dict):return '{'+','.join(js(k)+':'+js(v) for k,v in x.items())+'}'
    if type(x)==float:
        if x.is_integer() and abs(x)<1e21:return str(int(x))
        s=repr(x)
        if 'e' in s and 1e-6<=abs(x)<1e21:
            from decimal import Decimal
            return format(Decimal(s),'f')
        return re.sub(r'e-0(\d)','e-\\1',s)
    return json.dumps(x,ensure_ascii=False,allow_nan=False)


MODEL=old.sha(js(prior).encode())
