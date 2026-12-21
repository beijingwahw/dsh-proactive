"""Fit a four-symbol hidden Markov filter using only B139's early archive.
Each site has a fixed but unknown hazard. At a reset, redraw the latent
reliability from the common prior. Missing observations have likelihood one.
"""
from pathlib import Path
from math import fsum,log
import json,sys,hashlib

HERE=Path(__file__).resolve().parent
OLD=HERE.parent/'phase3-batch139'
HAZARDS=[0,1/64,1/16,1/4]
LEVELS=[.1,.3,.5,.7,.9]

def symbol(v):
    return int(v>800)+int(v>1000)+int(v>1250)

def sequences():
    raw=(OLD/'corpus.json').read_bytes()
    archive=json.loads(raw)
    assert len(archive)==51
    training={x['repo'].lower() for x in archive}
    assert len(training)==51 and not training.intersection(json.loads(p.read_bytes())['spec']['repo'].lower()
        for p in HERE.glob('meta-*.json'))
    series=[]
    for item in archive:
        rows=item['archive']
        assert len(rows)==36 and all(r[0]<='2026-10-08' for r in rows)
        for side in (1,2):
            scale=sum(sorted(r[side] for r in rows[:8])[3:5])
            series.append([symbol(r[side]*2000//scale) for r in rows[8:]])
    return series,hashlib.sha256(raw).hexdigest()

def likelihood(seq,h,emissions):
    mass=[.2]*5
    value=0.
    for y in seq:
        raw=[x*q[y] for x,q in zip(mass,emissions)]
        z=fsum(raw)
        value+=log(z)
        mass=[(1-h)*x/z+h/5 for x in raw]
    return value

def fit():
    # Fit the distribution of distance from threshold conditional on each
    # reliability level using soft assignments under the stationary grid.
    from math import exp
    series,digest=sequences()
    table=[[p/2,p/2,(1-p)/2,(1-p)/2] for p in LEVELS]
    for _ in range(12):
        counts=[[2.]*4 for _ in LEVELS]
        for seq in series:
            ll=[fsum(log(q[y]) for y in seq) for q in table]
            post=[exp(x-max(ll)) for x in ll]
            for row,m in zip(counts,post):
                for y in seq:row[y]+=m/fsum(post)
        table=[[p*a/(a+b),p*b/(a+b),(1-p)*c/(c+d),(1-p)*d/(c+d)]
            for p,(a,b,c,d) in zip(LEVELS,counts)]
    likelihoods=[[likelihood(s,h,table) for h in HAZARDS] for s in series]
    prior=[.25]*4
    for _ in range(12):
        counts=[2.]*4
        for ll in likelihoods:
            post=[p*exp(x-max(ll)) for p,x in zip(prior,ll)]
            for i,x in enumerate(post):counts[i]+=x/fsum(post)
        prior=[x/fsum(counts) for x in counts]
    return dict(corpus=digest,sites=len(series),symbols=sum(map(len,series)),hazards=HAZARDS,
        levels=LEVELS,emissions=table,prior=prior)

if __name__=='__main__':
    result=fit()
    dest=HERE/'prior.json'
    if sys.argv[1:]==['--record']:
        with dest.open('x',newline='\n') as f:json.dump(result,f,indent=2)
    else:
        assert not sys.argv[1:] and result==json.loads(dest.read_bytes())
    print(result)
