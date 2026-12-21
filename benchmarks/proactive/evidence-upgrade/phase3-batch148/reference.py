"""Use the B147 independent transition matrices. Rebuild every forecast
from visible past observations before reading the current file outcomes."""
import json,sys,re,importlib.util
from math import log,fsum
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
MODEL=old.sha(json.dumps(b.prior,separators=(',',':')).encode())
def read(name):return json.loads((HERE/(name+'.json')).read_bytes())
def load():
    if not __debug__:raise RuntimeError('enable assertions')
    archive=b.module('trial_archive',HERE/'data.py')
    freeze=(HERE/'freeze.json').read_bytes()
    assert old.sha(freeze)=='3d01925e4396f23d3d14475532011fe2e5fb59d00e3d224e28533c8d3047d7bc'
    for key,h in json.loads(freeze).items():
        raw=(ROOT/key).read_bytes()
        assert h in (old.sha(raw),old.sha(raw.replace(b'\r\n',b'\n'))),key
    cfg=archive.spec()
    used=set()
    for n in range(125,148):
        p=HERE.parent/f'phase3-batch{n}'/'protocol.json'
        if p.exists():used.update(s['repo'].lower() for s in json.loads(p.read_bytes()).get('sources',[]) if type(s)==dict and 'repo' in s)
    names={s['repo'].lower() for s in cfg['sources']}
    assert len(names)==len(cfg['sources']) and names.isdisjoint(used)
    training=json.loads((HERE.parent/'phase3-batch139'/'corpus.json').read_bytes())
    assert names.isdisjoint(x['repo'].lower() for x in training)
    assert b.prior==b.fit()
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
        if x==0:return '0'
        s=repr(x)
        if 'e' in s and 1e-6<=abs(x)<1e21:
            from decimal import Decimal
            return format(Decimal(s),'f')
        return re.sub(r'e-0(\d)','e-\\1',s)
    return json.dumps(x,ensure_ascii=False,allow_nan=False)

def offer(mass,mode,other,coin,remaining,flip):
    ref=b.offer(mass,'full',other,remaining,flip)
    greedy=ref['net']>1e-10
    prob=0. if mode in ('free','static','frozen','reset') else float(greedy) if mode=='greedy' else .875 if greedy else .125
    return dict(other=other^flip,scores=ref['scores'],preferred=ref['rank'],
        branches=[{k:v for k,v in row.items() if k!='scores'} for row in ref['branches']],
        stop=ref['stop'],hits=ref['hits'],net=ref['net'],price=.4,remaining=remaining,greedy=greedy,
        read=coin<old.GRID*prob,horizon=4,unit='work-credit',grid=old.GRID,draw=coin,
        candidates=['stop','observe'],probabilities={'stop':1.-prob,'observe':prob})

def verdict(t,mode):
    support=t['support']
    if t['origin']==91:reason='terminal'
    elif mode=='keep':reason='unconditional'
    elif mode=='expire':reason='temporary'
    elif support<2:reason='insufficient'
    elif t['logGain']<=1e-10:reason='log-loss'
    elif t['brierGain']<=1e-10:reason='brier'
    else:reason='supported'
    return {**{k:v for k,v in t.items() if k!='skip'},'reason':reason,'accept':reason in ('supported','unconditional')}

def admission(i,mode,mass,k,series,spent,trial,coin,previous):
    x=b.admission(i,mode,mass,k,series,spent)
    x.pop('corpus')
    return dict(x,version='paired-trial.v1',model=MODEL,previous=previous,observationDraw=coin,
        origin=trial['origin'] if trial else None,
        forecasts=dict(write=list(map(b.mean,mass)),skip=list(map(b.mean,trial['skip'])) if trial else None),
        budget=dict(actions=1,modelTokens=0,maxCredits=2.6,disclosures=16-spent))

def update(trial,k,hit,forecasts):
    if not trial or k!=trial['role']:return None
    p,q=forecasts['write'][k],forecasts['skip'][k]
    lg=(log(p)-log(q)) if hit else (log(1-p)-log(1-q))
    bg=(hit-q)**2-(hit-p)**2
    trial['support']+=1
    trial['logGain']+=lg
    trial['brierGain']+=bg
    return dict(origin=trial['origin'],role=k,hit=hit,logGain=lg,brierGain=bg)
