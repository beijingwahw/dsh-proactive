"""Score equal-cost interventions from fixed inputs with the Python world
filter and its explicit transition matrices. Never read future labels into
the predictor. Audit all local horizons and the registered joint tapes.
"""
import json,sys,gzip
from pathlib import Path
from math import fsum
import verify as v
here=Path(__file__).resolve().parent
def test(mode,c,start,stage,target=None,first=None,other=None):
    state=v.init(mode,start['weights'])
    worlds=v.old.states(False)
    mass=start['weights']
    anchor=start['anchor']
    totals={'count':0,'frozen':0.,'adaptive':0.,'combined':0.}
    ref=v.first(anchor)
    hits=[]
    for t in range(64):
        q=v.old.predictor(worlds,mass)
        paid=t%4==0
        coin=c['coins'][t//4] if paid else None
        w=dict(joint=q,draw=coin,reference=ref,preferred=v.first(q,ref))
        a=v.quote_gap(mode,anchor,w,[],totals)
        i=t+32
        y=[0<=x<=1000 for x in c['values'][i]]
        order=first if t==target else a['first']
        cutoff=v.L if paid and not y[order] else v.H
        act=order^(other if t==target else int(c['draws'][i][1]>=v.GRID*cutoff))
        hits.append(int(y[act]))
        labels=[None,None]
        labels[act]=y[act]
        level=stage if target is None or t==target else 2
        if paid and level>0:
            labels[order]=y[order]
            if mode=='minimax' and level==2:
                totals=v.update(a,order,labels)['totals']
        if t<63:_,mass=v.step(worlds,state,labels)
    return hits

def verify():
    data=json.loads((here/'horizon.json').read_bytes())
    report={}
    for mode in ['minimax','adapt']:
        results=data[mode]
        rows=results['rows']
        assert len(rows)==192
        for i,c in enumerate(json.loads((here/'inputs.json').read_bytes())['cases']):
            with gzip.open(here/'traces'/(c['key']+'-'+mode+'.json.gz')) as f:
                start=json.load(f)['checkpoints'][0]
            joint=results['global'][i*65]
            assert joint['rep']==-1 and joint['key']==c['key']
            for level,name in enumerate(['actionOnly','labels','full']):
                path=test(mode,c,start,level)
                assert sum(x for j,x in enumerate(path) if j%4)==joint[name]
            for j in range(16):
                t=4*j
                row=rows[16*i+j]
                assert (row['day'],row['key'],row['source'])==(t,c['key'],i//4)
                label=[0.]*63
                score=[0.]*63
                for first in range(2):
                    keep=v.H if 0<=c['values'][32+t][first]<=1000 else v.L
                    for other,p in enumerate((keep/2,(1-keep)/2)):
                        act=test(mode,c,start,0,t,first,other)
                        pair=test(mode,c,start,1,t,first,other) if other else act
                        full=test(mode,c,start,2,t,first,other) if mode=='minimax' else pair
                        assert act[:t+1]==pair[:t+1]==full[:t+1]
                        for n in range(t+1,64):
                            label[n-t-1]+=p*(pair[n]-act[n])
                            score[n-t-1]+=p*(full[n]-pair[n])
                for name,x in [('label',label),('score',score),('both',[a+b for a,b in zip(label,score)])]:
                    assert len(row[name])==63 and max(abs(a-b) for a,b in zip(x,row[name]))<1e-12
        for name in ('both','label','score'):
            for src in (None,0,1,2):
                chosen=[r for r in rows if src is None or r['source']==src]
                summary=results['pooled'] if src is None else results['sources'][src]
                local=summary[name]['local']
                prefix=[fsum(fsum(r[name][:h]) for r in chosen)/len(chosen) for h in range(1,64)]
                assert max(abs(x-y) for x,y in zip(prefix,local['curve'],strict=True))<1e-12
                assert abs(local['lo']-min(prefix))<1e-12 and abs(local['hi']-max(prefix))<1e-12
        report[mode]={}
        for end in (3,7,15,31,47,63):
            group=[r for r in rows if r['day']+end<64]
            def mean(n,records=group):
                return fsum(fsum(r['both'][:n]) for r in records)/len(records)
            report[mode][str(end)]=dict(count=len(group),firstThree=mean(3),throughEnd=mean(end),
                bySource=[mean(end,[r for r in group if r['source']==i]) for i in range(3)])
    return report

if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    out=verify()
    file=here/'windows.json'
    if sys.argv[1:]==['--record']:
        with file.open('x') as f:json.dump(out,f,indent=2,allow_nan=False)
    else:assert not sys.argv[1:] and json.loads(file.read_bytes())==out
    print(out['minimax']['15'])
