"""Exploratory. Remove all four native draw variances within an archived
block, keeping entry beliefs and revisions fixed. Exogenous files only."""
from pathlib import Path
from math import fsum
from collections import Counter
import gzip,json,sys
import verify as v
from support import laws

HERE=Path(__file__).resolve().parent
WORLDS=v.old.states(False)


def block(c,i,state,mass,ref,a):
    values=[[int(0<=v<=1000) for v in pair] for pair in c['values'][i:i+4]]
    def order(w):return v.first(v.old.predictor(WORLDS,w),ref)
    def step(s,y,j,k=None):
        labels=[None,None]
        labels[j]=bool(y[j])
        if k is not None:labels[k]=bool(y[k])
        nxt=s.copy()
        _,w=v.step(WORLDS,nxt,labels)
        return nxt,w
    # Cache a suffix only for identical visible histories. The two branches
    # may see different roles even with the same uniform.
    def walk(s,w,t):
        k=order(w)
        y=values[t]
        edges=[]
        hit=0.
        for j,prob in [(k,v.H),(1-k,1-v.H)]:
            r=0.
            if t<3:
                node=walk(*step(s,y,j),t+1)
                edges.append(node)
                r=node[1]
            hit+=prob*(y[j]+r)
        return k,hit,edges
    def changed(x,y):
        if x[0]!=y[0]:return 1.
        if not x[2]:return 0.
        return fsum(p*changed(u,w) for p,u,w in zip((v.H,1-v.H),x[2],y[2],strict=True))
    rank=order(mass)
    assert a['preferred']==rank
    y=values[0]
    post={}
    def node(j,k):
        key=(j,) if k is None or j==k else (0,1)
        if key not in post:post[key]=walk(*step(state,y,j,k),1)
        return post[key]
    options=[]
    for k in (0,1):
        move=now=later=0.
        for u,p in [(0,v.L),(v.L,v.H-v.L),(v.H,1-v.H)]:
            left=rank if u<v.H else 1-rank
            right=k if u<(v.H if y[k] else v.L) else 1-k
            base=node(left,None)
            other=node(right,k)
            move+=p*changed(base,other)
            now+=p*(y[right]-y[left])
            later+=p*(other[1]-base[1])
        assert abs(later)<=3*move+1e-11
        options.append(dict(change=move,direct=now,future=later,net=10.5*(now+later)-.4))
    # Update only from the actual choice. No simulated outcome flows to
    # another block. Check this transition against native receipts outside.
    return options


def run():
    support=json.loads((HERE/'support.json').read_bytes())
    contexts={r['context']['id']:r for r in support['events']}
    d=json.loads((HERE/'inputs.json').read_bytes())
    traces=[]
    sums={}
    for c in d['cases']:
        with gzip.open(HERE/'traces'/(c['key']+'-acquire.json.gz')) as f:t=json.load(f)
        start=t['checkpoints'][0]
        mass=start['weights']
        state=v.init('acquire',mass)
        ref=v.first(start['anchor'])
        events=[]
        for i in range(32,96,4):
            r=json.loads(t['windows'][i]['receipt'])
            a=r['acquisition']
            context=contexts.pop(r['id'])
            assert context['context']==r and context['targets']==laws(r)
            opts=block(c,i,state,mass,ref,a)
            events.append(dict(id=r['id'],t=i,options=opts))
            for name,dist in context['targets'].items():
                s=sums.setdefault(name,Counter())
                for p,o in zip(dist[1:],opts,strict=True):
                    s.update({k:p*x for k,x in o.items()})
                s.update(read=1-dist[0])
            for j in range(i,i+4):
                w=t['windows'][j]
                adm=json.loads(w['receipt'])
                v.check(v.old.predictor(WORLDS,mass),adm['joint'])
                v.check(state['probabilities'],adm['retention']['probabilities'])
                assert adm['retention']['preferred']==v.first(adm['joint'],ref)
                feedback,mass=v.step(WORLDS,state,w['result']['labels'])
                v.check(w['result']['retained'],feedback)
        v.check(state,t['checkpoints'][-1]['retention'])
        traces.append(dict(key=c['key'],blocks=events))
    assert not contexts
    for key,s in sums.items():
        assert abs(s['net']-(10.5*(s['direct']+s['future'])-.4*s['read']))<1e-8
        print(key,{k:round(x,5) for k,x in s.items()})
    return dict(scope='Local deviations from no purchase at acquire histories, integrated over all four native draws and each query law. Not whole policy values.',
        sums=sums,series=traces)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    out=run()
    p=HERE/'integrated.json'
    if sys.argv[1:]==['--record']:
        with p.open('x',encoding='utf8',newline='\n') as f:json.dump(out,f,indent=2,allow_nan=False)
    else:assert not sys.argv[1:] and json.loads(p.read_bytes())==out
