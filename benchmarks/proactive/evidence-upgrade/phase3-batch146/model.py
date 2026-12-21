"""Independent reference. Replace marginal observations by joint ones and
integrate over full histories. Do not use the TypeScript posterior recursion.
"""
import importlib.util, json, sys
from math import fsum, prod, isfinite
from pathlib import Path

HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[3]
def module(name,path):
    spec=importlib.util.spec_from_file_location(name,path)
    obj=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(obj)
    return obj

archive=module('review_archive',HERE/'data.py')
sys.path.insert(0,str(HERE.parent/'phase3-batch126'))
old=module('paired_oracle',HERE.parent/'phase3-batch126/verify.py')
W=old.states(False)
H=old.H

def check(x,y):
    if type(y)==float:
        assert type(x) in (float,int) and isfinite(x) and abs(x-y)<1e-9,(x,y)
    elif type(y)==dict:
        assert type(x)==dict and x.keys()==y.keys()
        for k,v in y.items():check(x[k],v)
    elif type(y)==list:
        assert type(x)==list and len(x)==len(y)
        for a,b in zip(x,y):check(a,b)
    else:assert type(x)==type(y) and x==y,(x,y)

def load():
    if not __debug__:raise RuntimeError('enable assertions')
    raw=(HERE/'freeze.json').read_bytes()
    assert old.sha(raw)=='2dec0413aadf3b2cfaa7f383c24b138d4f62441d5c21aec15ad4852157530d01'
    for k,h in json.loads(raw).items():
        x=(ROOT/k).read_bytes()
        assert h in (old.sha(x),old.sha(x.replace(b'\r\n',b'\n'))),k
    cfg=archive.spec()
    used=set()
    for p in HERE.parent.glob('phase3-batch*/meta-*.json'):
        if int(p.parent.name.split('batch')[1])>=146:continue
        entry=json.loads(p.read_bytes())
        if 'spec' in entry:used.add(entry['spec']['repo'].lower())
    for p in HERE.parent.glob('phase3-batch*/protocol.json'):
        if int(p.parent.name.split('batch')[1])>=146:continue
        used.update(s['repo'].lower() for s in json.loads(p.read_bytes()).get('sources',[]) if type(s)==dict and 'repo' in s)
    assert len({s['repo'].lower() for s in cfg['sources']}-used)==12
    raw=(HERE/'inputs.json').read_bytes()
    data=archive.materialize()
    assert data==json.loads(raw)
    return data,cfg,old.sha(raw)

def likelihood(q,role,hit,opposite=None):
    if opposite is None:
        p=q[2-role]+q[3]
        return p if hit else 1-p
    return q[2*hit+opposite if not role else 2*opposite+hit]

def posterior(facts,labels):
    # Count exchangeable patterns. Reviewed outcomes use one joint likelihood.
    counts={}
    for i,(role,y) in enumerate(facts):
        k=(role,y,labels.get(i))
        counts[k]=counts.get(k,0)+1
    raw=[prod(likelihood(q,*k)**n for k,n in counts.items()) for q in W]
    mass=fsum(raw)
    return mass,[x/mass for x in raw]

def decision(weights):
    q=old.predictor(W,weights)
    rank=int(q[1]>q[2]+1e-12)
    hits=64*(q[3]+H*q[2-rank]+(1-H)*q[1+rank])
    return q,rank,hits

def plan(facts,ids,labels,depth=2):
    left=8-len(labels)
    depth=min(depth,left)
    mass,w=posterior(facts,labels)
    joint,rank,baseline=decision(w)
    candidates=[]
    best,selected=0.,None
    seen=set()
    for i,key in enumerate(facts):
        if not depth:break
        if i in labels or key in seen:continue
        seen.add(key)
        child=[]
        for y in (False,True):
            new={**labels,i:y}
            z,state=posterior(facts,new)
            future=plan(facts,ids,new,depth-1)['best'] if depth>1 else 0.
            child.append((z/mass,decision(state)[2],future))
        check(fsum(t[0] for t in child),1.)
        immediate=10.5*(fsum(p*x for p,x,_ in child)-baseline)-.4
        gain=immediate+fsum(p*v for p,_,v in child)
        candidates.append(dict(index=i,id=ids[i],opposite=1-key[0],immediate=immediate,
            gain=gain,**{'pass':child[1][0]}))
        if gain>best+1e-10:best,selected=gain,i
    probs={'stop':int(selected is None),**{str(r['index']):int(r['index']==selected) for r in candidates}}
    return dict(version='paired-review.v1',unit='work-credit',price=.4,remaining=left,horizon=64,
        joint=joint,rank=rank,predictedHits=baseline,depth=depth,candidates=candidates,
        selected=selected,best=best,probabilities=probs)

def disclose(c,facts,ids,index):
    role=1-facts[index][0]
    value=c['values'][index][role]
    return dict(index=index,id=ids[index],role=role,digest=old.sha(old.content(1,value)),hit=0<=value<=1000)
