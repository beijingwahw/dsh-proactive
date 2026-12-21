"""Independently condition the exhaustive panel tables on each audit result.
Bitsets contain assignments sorted by total reward. Also count uniformly
sampled query subsets exactly, without replacement or a simulation prior.
"""
from collections import Counter
from math import comb
from itertools import combinations
from grade_envelope import grade
from score177 import HERE,read,check,sha
import sys,json

def table(i,r,inputs,design):
    outcomes,options=grade(r,True)
    sorted_indices=sorted(range(len(outcomes)),key=outcomes.__getitem__)
    ordered=[outcomes[j] for j in sorted_indices]
    queries=[]
    dates=inputs['dates'][i]
    meta=design['sources'][inputs['eligible'][i]]
    m=r['ambiguous']
    for j,worlds in enumerate(options):
        if len(worlds)==1:continue
        assert j%2
        m-=1
        mask=worlds[0]^worlds[1]
        assert mask in (1,2)
        site=int(mask==1)
        assert not worlds[0]&mask and worlds[1]&mask
        # Pack the indices compatible with a positive answer.
        pos=bytearray((len(outcomes)+7)//8)
        for t,v in enumerate(sorted_indices):
            if v>>m&1:pos[t//8]|=1<<(t%8)
        revision=sha(['paired',inputs['protocol'],meta['hash'],dates[:8],dates[72+j],'valid-config-change.v1'])
        queries.append((dict(revision=revision,site=site,day=64+j),int.from_bytes(pos,'little')))
    assert m==0
    return ordered,queries

def interval(ordered,bits):
    assert bits>0
    return ordered[(bits&-bits).bit_length()-1],ordered[bits.bit_length()-1]

def answer(inputs,i,q):
    case=inputs['cases'][4*i]
    assert case['order']==0
    return case['values'][q['day']][q['site']]<=1000

def cost(x):
    lo,hi=x
    return -hi*lo/(hi-lo) if lo<0<hi else 0

def verify(tables,inputs,record):
    mode=record['policy']
    full=[(1<<len(v))-1 for v,_ in tables]
    actual=[]
    def bound(lo,hi):return dict(lower=lo,upper=hi)
    def total():
        endpoints=[interval(tables[i][0],bits) for i,bits in enumerate(full)]
        return tuple(map(sum,zip(*endpoints,strict=True)))
    for j,step in enumerate(record['steps']):
        lower,upper=total()
        assert lower<=0<upper and j<record['cap']
        choices=[]
        for i,(v,queries) in enumerate(tables):
            left,right=interval(v,full[i])
            for q,mask in queries:
                if not (full[i]&mask and full[i]&~mask):continue
                def branch(bits):
                    a,b=interval(v,full[i]&bits)
                    return lower-left+a,upper-right+b
                no,yes=branch(~mask),branch(mask)
                assert min(no[0],yes[0])==lower and max(no[1],yes[1])==upper
                regret=max(cost(no),cost(yes))
                width=max(h-l for l,h in (no,yes))
                priority=dict(regret=regret,width=width,oldest=q['day'],latest=-q['day'])[mode]
                choices.append((dict(index=i,q=q,left=bound(*no),right=bound(*yes),
                    worstWidth=width,worstRegret=regret,priority=priority),mask))
        best,mask=min(choices,key=lambda x:x[0]['priority'])
        # Do not release a label before the independently selected question matches.
        check(step['best'],best)
        i=best['index']
        hit=answer(inputs,i,best['q'])
        full[i]&=mask if hit else ~mask
        after=bound(*total())
        check(step,dict(current=bound(lower,upper),menu=len(choices),best=best,hit=hit,after=after))
        actual.append(after)
    lo,hi=total()
    assert lo>0 or hi<=0 or len(actual)==record['cap']
    verdict='support' if lo>0 else 'logger' if hi<=0 else 'unidentified'
    assert record['cap']==64 and record['verdict']==verdict
    check(record['bounds'],bound(lo,hi))
    assert abs(record['fee']-.4*len(actual))<1e-10
    return dict(reads=len(actual),interval=[lo/10,hi/10],fee=record['fee'],verdict=verdict,
                lowerAfterFee=round(lo/10-record['fee'],6),byFour=actual[min(len(actual),4)-1])

def random_benchmark(tables,inputs,kmax=5):
    # Retrospective: queries and their costs are uniform, the unknown bits
    # are fixed by the archive. Do not use these labels in the online rule.
    distribution=Counter({(0,0):1})
    n=0
    for i,(v,qs) in enumerate(tables):
        n+=len(qs)
        exact=[mask if answer(inputs,i,q) else ~mask for q,mask in qs]
        local=Counter()
        for k in range(min(kmax,len(qs))+1):
            for subset in combinations(exact,k):
                bits=(1<<len(v))-1
                for mask in subset:bits&=mask
                lo,_=interval(v,bits)
                local[k,lo]+=1
        merged=Counter()
        for (x,l),count in distribution.items():
            for (y,t),f in local.items():
                if x+y<=kmax:merged[x+y,l+t]+=count*f
        distribution=merged
    rows=[]
    for k in range(kmax+1):
        values={l:c for (j,l),c in distribution.items() if j==k}
        size=sum(values.values())
        assert size==comb(n,k)
        wins=sum(c for l,c in values.items() if l>0)
        rows.append(dict(reads=k,count=size,certified=wins,probability=wins/size,
                         bestLower=max(values)/10,meanLower=sum(l*c for l,c in values.items())/(10*size)))
    return rows

def main():
    inputs=read(HERE/'inputs.json')
    design=read(HERE/'protocol.json')
    bounds=read(HERE/'envelope.json')
    audit=read(HERE/'audit.json')
    report={}
    assert len(audit)==8
    for mode in ['never','prudent']:
        streams=[r for r in bounds if r['logger']==mode]
        assert [r['source'] for r in streams]==list(range(len(inputs['eligible'])))
        tables=[table(i,r,inputs,design) for i,r in enumerate(streams)]
        paths={r['policy']:verify(tables,inputs,r) for r in audit if r['logger']==mode}
        assert set(paths)=={'width','regret','oldest','latest'}
        rand=random_benchmark(tables,inputs)
        report[mode]=dict(paths=paths,uniform=rand)
        trials=read(HERE/f'meter-{mode}.json')
        order=['regret','width','oldest','latest']
        assert len(trials)==16
        for i,x in enumerate(trials):
            policy=order[(i//4+i%4)%4]
            assert (x['logger'],x['repeat'],x['mode'])==(mode,i//4,policy)
            decision=paths[policy]
            reads=min(4,decision['reads'])
            lo,hi=[decision['byFour'][k] for k in ('lower','upper')]
            verdict='support' if lo>0 else 'logger' if hi<=0 else 'unidentified'
            assert x['reads']==reads and x['verdict']==verdict
            meter=x['meter']
            assert min(meter.values())>=0 and meter['wall']<=6000
            cpu=(meter['user']+meter['system'])/1000
            bill=.4*reads+.001*cpu+.0001*meter['wall']
            assert cpu<=3000 and bill<=5.2 and abs(x['cost']-bill)<1e-10
            assert abs(x['lower']-(lo/10-bill))<1e-10
        print(mode,paths['width'],rand[4])
    path=HERE/'audit-report.json'
    if sys.argv[1:]==['--record']:
        with path.open('x',newline='\n') as f:json.dump(report,f,indent=2)
    else:
        assert not sys.argv[1:]
        check(read(path),report)

if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    main()
