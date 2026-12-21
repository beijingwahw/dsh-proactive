"""Score transfer with exhaustive completions of the logged reference outcomes.
Re-use B177 enumeration with B175 file identifiers and the new four-query cap.
"""
from pathlib import Path
import sys,json
from itertools import combinations
from functools import lru_cache
HERE=Path(__file__).resolve().parent
ARCHIVE=HERE.parent/'phase3-batch175'
sys.path.insert(0,str(ARCHIVE))
from score175 import check,trace,sha,read,signal,counts,posterior,outcome,HI,LO,GRID
from math import comb,fsum

@lru_cache(None)
def offer(c,first):
    return 105*posterior(c,False)['law'][first+1]*(HI-LO)/GRID>4+1e-9

def transpose(z,k):return z if not k%2 else 2*(z%2)+z//2

def grade(r,keep=False):
    i,logger=r['source'],r['logger']
    tapes=[]
    options=[set(range(4)) for _ in range(32)]
    for k in range(4):
        log=trace(f'native/{i}-{k}-{logger}.json.gz')
        assert (log['source'],log['panel'],log['mode'])==(i,k,logger)
        tape=[]
        for j,day in enumerate(log['days']):
            p=json.loads(day['admission'])['plan']
            act=p['action']
            assert p['index']==j+64 and p['first']==act%2
            f=day['w']['fact']
            assert p['probabilities'][p['candidates'].index(act)]==1
            u=f['draw']
            allowed={z for z in range(4) if outcome(transpose(z,k),act,u)[0]==f}
            options[j]&=allowed
            tape.append((act,u,105*int(f['hit'])-22-4*int(act>=2)))
        tapes.append(tape)
    assert all(1<=len(o)<=2 for o in options)
    # On mandatory direct dates neither reward nor observation depends
    # on the hidden bit. Explicitly verify and quotient these duplicates.
    for j in range(0,32,2):
        for k,tape in enumerate(tapes):
            a,u,_=tape[j]
            assert a<2 and len({signal(outcome(transpose(z,k),a,u)[1]) for z in options[j]})==1
    assignments=[sorted(o) if j%2 else [min(o)] for j,o in enumerate(options)]
    assert r['ambiguous']==sum(len(o)>1 for o in assignments)
    size=2**r['ambiguous']
    combined=[0]*size
    for k,tape in enumerate(tapes):
        pre=trace(f'traces/{i}-{k}-random.json.gz')
        prefix=[signal(d['state']['samples'][0]) for d in pre['days']]
        def score(seq,j,delta):
            if j==32:
                yield delta
                return
            a,u,b=tape[j]
            first=a%2
            buy=j%2 and offer(counts(seq),first)
            result=[]
            for z in assignments[j]:
                _,obs,value=outcome(transpose(z,k),first+2*buy,u)
                result.append((signal(obs),value-b))
            if len(result)==2 and result[0]==result[1]:
                # Duplicate the entire ordered vector. Every assignment
                # still contributes once to the final independent scan.
                sym,v=result[0]
                tail=list(score(seq+[sym],j+1,delta+v))
                yield from tail
                yield from tail
            else:
                for sym,v in result:yield from score(seq+[sym],j+1,delta+v)
        combined=[x+y for x,y in zip(combined,score(prefix,0,0),strict=True)]
    assert len(combined)==size
    lo,hi=min(combined),max(combined)
    for name,bound in [('min',lo),('max',hi)]:
        e=r[name]
        assert e['delta']==bound
        index=0
        for z,o,j in zip(e['witness'],options,range(32),strict=True):
            assert z in o
            if j%2 and len(o)>1:index=index*2+sorted(o).index(z)
        assert combined[index]==bound
    if keep:return combined,assignments
    return dict(source=i,logger=logger,assignments=size,interval=[lo/10,hi/10],
        minCount=combined.count(lo),maxCount=combined.count(hi))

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
    assert record['cap']==4 and record['verdict']==verdict
    check(record['bounds'],bound(lo,hi))
    assert abs(record['fee']-.4*len(actual))<1e-10
    return dict(reads=len(actual),interval=[lo/10,hi/10],fee=record['fee'],verdict=verdict,
                lowerAfterFee=round(lo/10-record['fee'],6),byFour=actual[-1] if actual else bound(lo,hi))

