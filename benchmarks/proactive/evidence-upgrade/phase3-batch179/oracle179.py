"""Enumerate all behavior-compatible file contents and independently score
each panel. Partition hypotheses with integer bitsets sorted by payoff.
"""
from functools import lru_cache
from fractions import Fraction
from hashlib import sha256
from base64 import b64decode
from native179 import HERE,DESIGN,check,counts,posterior,sha,trace,read,signal,outcome,HI,LO,GRID
import json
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
    return ordered,queries,options

def interval(ordered,bits):
    assert bits>0
    return ordered[(bits&-bits).bit_length()-1],ordered[bits.bit_length()-1]

