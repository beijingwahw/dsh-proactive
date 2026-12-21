"""Unnormalized component likelihoods, separate backward messages.
No held-out labels, TS predictions or actions are inputs to prices."""
from math import fsum
from concurrent.futures import ProcessPoolExecutor
import json,gzip,sys
from record import HERE,SOURCE
sys.path.insert(0,str(SOURCE))
from excursion_oracle import PRIOR,HI,LO,GRID,check,outcome
from transition_oracle import BOTH
from joint_oracle import UTILITY,outcomes


def direct(q):
    return [fsum(r*x for r,x in zip(row,q)) for row in UTILITY[:2]]


def optimize(t,a):
    groups={}
    total=0.
    for z,row in enumerate(t):
        for p,r,key,_ in outcomes(a,z):
            total+=p*r*fsum(row)
            v=groups.setdefault(key,[0.]*4)
            for y in range(4):v[y]+=p*row[y]
    return total+fsum(max(direct(v)) for v in groups.values())


def conditional(t):
    # For direct dispatch, separately optimize on each observed role/bit.
    result=[fsum(x*y for x,y in zip(row,map(fsum,t))) for row in UTILITY[:2]]
    continuation=[]
    for f in [0,1]:
        values=[]
        for hit in [0,1]:
            q=[fsum(t[z][y] for z in range(4) if ((z>>(1-f))&1)==hit) for y in range(4)]
            u=direct(q)
            values.append(max(u))
            continuation.append(None if not fsum(q) else int(q[1]>q[2]+1e-12*fsum(q)))
        for a in [0,1]:result[a]+=fsum(values)*(HI/GRID if f==a else 1-HI/GRID)
    return result,continuation


def matrix():
    return [[0.]*4 for _ in range(4)]


def add(t,weights,kernel):
    for z,(row,scale) in enumerate(zip(kernel,weights)):
        dst=t[z]
        dst[0]+=scale*row[0]
        dst[1]+=scale*row[1]
        dst[2]+=scale*row[2]
        dst[3]+=scale*row[3]


def dot(q,rows):
    a,b,c,d=q
    x,y,z,t=rows
    return [a*x[i]+b*y[i]+c*z[i]+d*t[i] for i in range(4)]


def verify(history,r=None):
    n=len(history)
    rows=PRIOR['cells']
    allowed=[]
    for s in history:
        f=s['role']
        vals=[z for z in range(4) if bool(z&(2>>f))==s['hit']]
        if s['disclosed'] is not None:
            vals=[z for z in vals if bool(z&(2>>(1-f)))==s['disclosed']]
        allowed.append(vals)
    # Condition on the complete component path, no per-step rescaling.
    # Only the positive hidden-bit joint is accumulated. Recover its
    # complement by subtraction, unlike the two independent TS sums.
    yes=[matrix() for _ in history]
    joint=matrix()
    perfect=0.
    for k,kernel in enumerate(BOTH):
        mass=rows[k%len(rows)]
        prefixes=[]
        for vals in allowed:
            prior=[0.,0.,0.,0.]
            for z in vals:prior[z]=mass[z]
            prefixes.append(prior)
            mass=dot(prior,kernel)
        add(joint,mass,kernel)
        for z in allowed[-1]:
            branch=matrix()
            add(branch,kernel[z],kernel)
            perfect+=prefixes[-1][z]*max(conditional(branch)[0])
        backward=kernel
        for i in reversed(range(n)):
            vals=allowed[i]
            if len(vals)==2:
                state=vals[1]
                add(yes[i],[prefixes[i][state]*x for x in backward[state]],kernel)
            if i:
                # Only rows compatible with the just-processed observation
                # contribute when integrating a previous state.
                support=[backward[z] if z in vals else [0.]*4 for z in range(4)]
                backward=[dot(q,support) for q in kernel]
    denom=fsum(map(fsum,joint))
    assert denom>0
    law=[[v/denom for v in row] for row in joint]
    values=[optimize(law,a) for a in range(4)]
    baseline=max(values[:2])
    live=max(values[2:])
    upper=perfect/denom-.4
    quotes=[]
    for i in reversed(range(n)):
        if len(allowed[i])!=2:continue
        positive=[[v/denom for v in row] for row in yes[i]]
        negative=[[x-y for x,y in zip(q,w)] for q,w in zip(law,positive)]
        result=[conditional(t) for t in (negative,positive)]
        value=fsum(max(x) for x,_ in result)-.4
        assert baseline-.4-1e-9<=value<=upper+1e-9
        quotes.append(dict(index=i,role=1-history[i]['role'],value=value,probability=fsum(map(fsum,positive)),
                           first=[int(x[1]>x[0]+1e-10) for x,_ in result],
                           continuation=[q for _,q in result]))
    best=max((x['value'] for x in quotes),default=None)
    if r is None:return dict(law=law,baseline=baseline,upper=upper,offers=quotes,best=best)
    check(r['law'],law)
    for key,v in dict(values=values,baseline=baseline,live=live,upper=upper).items():check(r[key],v)
    assert r['excluded']==(upper<max(baseline,live)-1e-10)
    assert len(r['offers'])==sum(len(x)==2 for x in allowed)
    check(r['offers'],quotes)
    check(r['best'],best)
    return baseline,live-baseline,upper-baseline,best-baseline,len(quotes)


def panel(k):
    with gzip.open(SOURCE/f'traces/{k}-random.json.gz') as file:days=json.load(file)['days']
    with gzip.open(HERE/'audit.jsonl.gz') as file:
        rows=[x for x in map(json.loads,file) if x['k']==k]
    assert len(rows)==16
    results=[]
    for row,i in zip(rows,range(64,96,2),strict=True):
        assert row['i']==i and len(row['proposals'])==5
        values=[]
        for j,r in enumerate(row['proposals']):
            history=[d['state']['samples'][j] for d in days[:i]]
            values.append(verify(history,r))
        baseline,live,perfect,archive,count=zip(*values)
        entry=dict(baseline=fsum(baseline),live=max(live),ideal=max(perfect),archive=max(archive))
        for name,x in entry.items():check(row[name],x)
        assert row['excluded']==(max(perfect)<max(0,max(live))-1e-10)
        choice='archive' if max(archive)>max(0,max(live))+1e-10 else 'live' if max(live)>1e-10 else 'direct'
        assert row['choice']==choice
        if choice=='live':
            target=next(j for j,v in enumerate(live) if v>=max(live)-1e-10)
            assert row['selected']==target and row['question'] is None
            for j,p in enumerate(row['proposals']):
                u=p['values']
                assert row['actions'][j]==(2+int(u[3]>u[2]+1e-10) if j==target else int(u[1]>u[0]+1e-10))
        results.append(dict(**entry,panel=k,index=i,choice=choice,excluded=row['excluded'],questions=sum(count)))
    return results


def main():
    with ProcessPoolExecutor(4) as workers:
        rows=[x for group in workers.map(panel,range(4)) for x in group]
    report=dict(postHoc=True,native=False,metered=False,deployed=False,blocks=len(rows),
        offers=sum(r['questions'] for r in rows),excluded=sum(r['excluded'] for r in rows),
        live=sum(r['choice']=='live' for r in rows),maxArchive=max(r['archive'] for r in rows),
        smallestGap=min(r['live']-r['ideal'] for r in rows),
        liveMinusArchive=min(r['live']-r['archive'] for r in rows))
    print(report)
    path=HERE/'comparison.json'
    report['details']=rows
    if sys.argv[1:]==['--record']:
        with path.open('x',newline='\n') as f:json.dump(report,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:]
        check(json.loads(path.read_bytes()),report)


if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    main()
