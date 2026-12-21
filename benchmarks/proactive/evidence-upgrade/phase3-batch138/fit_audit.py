"""Rebuild every training trajectory and both branch counters, independently
of the JS actor. Share posterior work only on identical observed prefixes."""
from pathlib import Path
from math import fsum, floor
from itertools import product
import hashlib, json, sys, importlib.util

HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('base',HERE.parent/'phase3-batch137'/'verify.py')
v=importlib.util.module_from_spec(spec)
spec.loader.exec_module(v)
worlds=v.old.states(False)
grid=[0,5,10,20,40,100]
pairs=list(product(grid,repeat=2))
H,L,G=v.H,v.L,v.GRID


def observe(y,k,read,draw):
    picked=k if draw<G*(L if read and not y[k] else H) else k^1
    return tuple(x if j==picked or read and j==k else None for j,x in enumerate(y)),int(not y[picked])


def rebuild():
    raw=(HERE/'corpus.json').read_bytes()
    rows=[dict(cents=list(x),gains=[],support=[0,0],takes=[0,0]) for x in pairs]
    for src in json.loads(raw):
        archive=src['archive']
        assert len(archive)==28 and max(a[0] for a in archive)<='2026-09-30'
        totals=[0]*len(rows)
        for rep in range(4):
            seed=json.dumps(['b138-outer-v1',src['batch'],src['index'],rep],separators=(',',':')).encode()
            tape=hashlib.shake_256(seed).digest(23*6)
            draws=[int.from_bytes(tape[k:k+6],'big') for k in range(0,len(tape),6)]
            for roles in [(1,2),(2,1)]:
                den=[sum(sorted(day[j] for day in archive[:8])[3:5]) for j in roles]
                truth=[[day[j]*2000//z<=1000 for j,z in zip(roles,den)] for day in archive[8:]]
                w=[1/75]*75
                for i in range(8):
                    k=v.first(v.old.predictor(worlds,w))
                    labels,_=observe(truth[i],k,i%4==0,draws[i])
                    w=v.old.posterior(worlds,w,labels)
                ref=v.first(v.old.predictor(worlds,w))
                for phase in range(4):
                    def walk(t,state,mass,candidates):
                        if t==12:return
                        paid=t%4==phase
                        q=v.old.predictor(worlds,mass)
                        rival=v.first(q,ref)
                        gap=fsum(prob for prob,p in zip(state['probabilities'],state['states'])
                            if v.first(v.old.predictor(worlds,p),ref)!=ref)
                        branch=int(gap>=2/3-1e-12)
                        def hit(k):return fsum(prob*v.expected(bits,k,False) for bits,prob in zip(v.BITS,q))
                        benefit=hit(rival)-hit(ref)
                        miss=1-hit(rival)
                        bits=truth[t+8]
                        groups={}
                        for j,b in candidates:
                            k=int(draws[20+t//4]>=G//2) if paid else ref
                            if not paid and b and rival!=ref:
                                rows[j]['support'][branch]+=1
                                if benefit-pairs[j][branch]/100*miss>1e-12:
                                    k=rival
                                    rows[j]['takes'][branch]+=1
                                    totals[j]+=int(bits[k])-int(bits[ref])
                            observation,cost=observe(bits,k,paid,draws[t+8])
                            groups.setdefault(observation,[]).append((j,b-cost*int(not paid and k!=ref)))
                        for obs,group in groups.items():
                            child=state.copy()
                            _,p=v.step(worlds,child,obs)
                            walk(t+1,child,p,group)
                    walk(0,v.init('reserve',w),w,[(j,4) for j in range(len(rows))])
        for row,x in zip(rows,totals):row['gains'].append(x)
    for row in rows:
        scaled=[x*(2*H-1)/32 for x in row['gains']]
        assert len(scaled)==45
        row['clipped']=fsum(max(-1.,min(1.,x)) for x in scaled)/45
        row['pooled']=fsum(scaled)/45
    def winner(key,common=False):
        def order(row):
            u,w=row['cents']
            return (-floor(row[key]*1e10+.5),abs(u-10)+abs(w-10),u,w)
        return min((row for row in rows if not common or row['cents'][0]==row['cents'][1]),key=order)['cents']
    return dict(corpusHash=hashlib.sha256(raw).hexdigest(),rows=rows,winners=dict(
        transfer=winner('clipped'),pooled=winner('pooled'),**{'global':winner('clipped',True)}))


if __name__=='__main__':
    if not __debug__ or sys.argv[1:]:raise RuntimeError('assertions required and no flags')
    result=rebuild()
    v.check(json.loads((HERE/'fit.json').read_bytes()),result)
    print('All training prices, source returns and branch counts verified',result['winners'])
