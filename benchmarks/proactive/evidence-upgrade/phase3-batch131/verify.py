"""Offline evaluation on archived, pre-action receipts. Reuse the native
file verifier, reconstruct adaptive filtering by enumerating observation symbols.
"""
import json,gzip,sys,importlib.util
from itertools import product
from math import exp,log,fsum,isfinite
from collections import Counter
from pathlib import Path
HERE=Path(__file__).resolve().parent
def module(name,path):
    spec=importlib.util.spec_from_file_location(name,path)
    obj=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(obj)
    return obj

inputs=module('archive',HERE/'data.py')
sys.path.insert(0,str(HERE.parent/'phase3-batch126'))
old=module('previous',HERE.parent/'phase3-batch126'/'verify.py')
H,L,GRID=old.H,old.L,old.GRID
S,check,native,sha=old.S,old.check,old.native,old.sha
PROTOCOL=inputs.PROTOCOL
INPUTS='946a2594405109f42bb7170e5c21aeac5fc89c2577d2b07253ead7a29ba178f9'


def load():
    raw=(HERE/'inputs.json').read_bytes()
    assert sha(raw)==INPUTS and json.loads(raw)==inputs.materialize()
    return json.loads(raw),inputs.spec()


def first(p,tie=0):
    return tie if abs(p[1]-p[2])<=1e-12 else int(p[1]>p[2])


KERNELS=['stay','standard','fast','level','left','right','swap']
ACTIVE={'timed','raw','uniform','early','late','masked','shuffle','noRead'}
COORDS=list(product(range(5),range(5),range(3)))


def transitions(kind):
    # Enumerate every destination from each single old world. This builds
    # a sparse row stochastic matrix independently of the pooled JS update.
    rows=[]
    for i,(x,y,r) in enumerate(COORDS):
        if kind=='stay':yield_=[(i,1.)]
        else:
            if kind=='swap':pool=[COORDS.index((y,x,r))]
            elif kind=='level':pool=[k for k,(a,b,j) in enumerate(COORDS) if a-b==x-y]
            elif kind=='left':pool=[k for k,(a,b,j) in enumerate(COORDS) if b==y and j==r]
            elif kind=='right':pool=[k for k,(a,b,j) in enumerate(COORDS) if a==x and j==r]
            else:pool=list(range(len(COORDS)))
            rate={'standard':1/24,'swap':1/8}.get(kind,1/4)
            yield_=[(k,rate/len(pool)) for k in pool]+[(i,1-rate)]
        check(fsum(z for _,z in yield_),1.)
        rows.append(yield_)
    return rows


MATRICES={k:transitions(k) for k in KERNELS}


def init(mode,mass):
    names=KERNELS if mode in ACTIVE else ['stay']
    return dict(kernels=names,probabilities=[1/len(names)]*len(names),states=[mass[:] for _ in names])


def step(worlds,state,labels):
    match=[k for k,bits in enumerate(product([False,True],repeat=2)) if
           all(y is None or y==bit for y,bit in zip(labels,bits))]
    obs=[fsum(q[k] for k in match) for q in worlds]
    vals=[]
    states=[]
    for key,w in zip(state['kernels'],state['states'],strict=True):
        raw=[a*b for a,b in zip(w,obs,strict=True)]
        z=fsum(raw)
        vals.append(z)
        if key=='standard':
            states.append(old.posterior(worlds,w,labels))
        elif key=='fast':
            states.append([.75*v/z+.25/75 for v in raw])
        else:
            row=[0.]*75
            for v,dests in zip(raw,MATRICES[key],strict=True):
                for j,p in dests:row[j]+=p*v/z
            states.append(row)
        check(fsum(states[-1]),1.)
    prior=state['probabilities']
    denom=fsum(v*p for v,p in zip(vals,prior))
    weights=[v*p/denom for v,p in zip(vals,prior)]
    state.update(probabilities=weights,states=states)
    combined=[fsum(p*x for p,x in zip(weights,col)) for col in zip(*states)]
    return dict(likelihoods=vals,predictive=denom,probabilities=weights),combined


BITS=list(product([0,1],repeat=2))


def expected(bits,role,read):
    same=L if read and not bits[role] else H
    return same*bits[role]+(1-same)*bits[role^1]


def gain(bits,rank):
    return (expected(bits,0,True)+expected(bits,1,True))/2-expected(bits,rank,False)


def estimate(labels,rank):
    if None in labels:return 0.
    pair=sum((1-(H if y else L))/2 for y in labels)
    return gain(labels,rank)/pair


def bucket(q):return int(abs(q[1]-q[2])>=.2-1e-12)
def lift(q,k):return fsum(x*gain(bits,k) for x,bits in zip(q,BITS))


def onward(read,state,q,ref,rank,worlds,factors):
    # Re-run each possible filtering step from the original state.
    # No joint two-period table or optimized updates from the runtime.
    symbols=Counter()
    for bits,mass in zip(BITS,q):
        for u in ([0,1] if read else [rank]):
            same=L if read and not bits[u] else H
            for chosen,chance in ((u,same),(1-u,1-same)):
                obs=[None,None]
                obs[chosen]=bits[chosen]
                if read:obs[u]=bits[u]
                symbols[tuple(obs)]+=chance*mass/(1+int(read))
    check(sum(symbols.values()),1.)
    direct=raw=adj=0.
    for obs,prob in symbols.items():
        _,w=step(worlds,state.copy(),obs)
        nxt=old.predictor(worlds,w)
        k=first(nxt,ref)
        direct+=prob*fsum(x*expected(y,k,False) for x,y in zip(nxt,BITS))
        delta=prob*lift(nxt,k)
        raw+=delta
        adj+=delta*factors[bucket(nxt)]
    return dict(direct=direct,raw=raw,adjusted=adj)


def schedule(cfg,i,spent,q,rank,ref,worlds,state,cal):
    slot=i%4
    m=cfg['mode']
    coin=cfg['when'][i//4-8] if slot==0 else None
    factors=[min(1.5,max(.25,(1.5+b['observed'])/(1.5+b['predicted']))) for b in cal]
    raw=lift(q,rank)
    adjusted=raw*factors[bucket(q)]
    forecast=adv=None
    if m=='noRead' or spent or slot>=2:p=0
    elif slot==1:p=1
    elif m not in ('raw','timed'):p={'early':1,'late':0}.get(m,.5)
    else:
        paid,unpaid=[onward(r,state,q,ref,rank,worlds,factors) for r in (True,False)]
        future=paid['direct']-unpaid['direct']
        baseline=raw+future-unpaid['raw']
        adv=baseline if m=='raw' else adjusted+future-unpaid['adjusted']
        p=.5 if abs(adv)<=1e-10 else (7 if adv>0 else 1)/8
        forecast=dict(afterRead=paid,afterSkip=unpaid,future=future,baseline=baseline)
    return dict(version='two-window.v1',bin=bucket(q),raw=raw,factors=factors,adjusted=adjusted,
        projection=forecast,advantage=adv,probability=p,draw=coin,read=(coin or 0)<p*GRID)


def plan(cfg,i,worlds,mass,offers,spent,last,anchor,state,cal):
    mode=cfg['mode']
    a=old.plan('track',cfg,i,worlds,mass,offers,spent,last,anchor,[0]*3)
    a['version']='paired-timing.v1/'+mode
    if i<32:return a
    a.pop('comparison')
    ref=first(anchor)
    q=old.predictor(worlds,mass)
    check(q,a['joint'])
    rank=first(q,0 if mode in ('reset','static') else ref)
    timing=schedule(cfg,i,spent,q,rank,ref,worlds,state,cal)
    paid=timing['read']
    a.update(timing=timing,enable=paid,assumption='exogenous revisions, one fair inspection in first two slots, fixed native law',
        wait=10.5*timing['projection']['afterSkip']['raw'] if timing['projection'] else 0)
    coin=cfg['coins'][(i-32)//4] if paid else None
    j=int(coin>=GRID//2) if paid else rank
    a['retention']=dict(version='conditional-transitions.v1',reference=ref,preferred=rank,
        first=j,draw=coin,grid=GRID,probabilities=state['probabilities'],kernels=state['kernels'],
        forecasts=[old.predictor(worlds,w) for w in state['states']],joint=q)
    u,v=S[j],S[1-j]
    def success(role,inspect):
        total=0
        for cell,z in enumerate(q):
            bits=(cell>>1,cell&1)
            same=H if not inspect or bits[role] else L
            total+=z*(same*bits[role]+(1-same)*bits[role^1])
        return total
    gross=10.5*timing['raw']
    a.update(ordered=[u,v],actionLaw=dict(base={u:H,v:1-H},redirect={u:L,v:1-L}),
        gross=gross,net=gross-.4,predictedHits={'none':success(rank,False)})
    a.update(candidates=['none'],probabilities={'none':1},selected='inspect:'+u if paid else 'none')
    if not spent and i%4<2:
        p=timing['probability']
        a.update(candidates=['none','inspect:s0','inspect:s1'],
            probabilities={'none':1-p,'inspect:s0':p/2,'inspect:s1':p/2})
        for k in range(2):a['predictedHits']['inspect:'+S[k]]=success(k,True)
    return a


def config(c,mode,series):
    cfg=dict(tenantId='paired',series=series,firstAt=10000,mode=mode,scopes=S,
        rule='paired-timing.v1',coins=c['coins'],when=c['when'])
    if mode=='shuffle':cfg['swaps']=c['swaps']
    return cfg


def score(mode,c,cfg,t,ids):
    assert t['protocol']==PROTOCOL and t['inputs']==INPUTS and t['key']==c['key']
    assert len(t['windows'])==96 and t['node'].startswith(('v22.','v24.'))
    assert cfg['series'] not in ids
    ids.add(cfg['series'])
    check(t['cfg'],cfg)
    worlds=old.states(False)
    mass=[1/len(worlds)]*len(worlds)
    anchor=last=None
    offers=[]
    spent=0
    state=None
    cal=[dict(observed=0.,predicted=0.,count=0) for _ in range(2)]
    losses=[]
    netLoss=0.
    totals={'train':Counter(),'eval':Counter()}
    path=[]
    events=[]
    meter=dict(user=0,system=0,wall=0.)
    checks=iter(t['checkpoints'])
    for i,w in enumerate(t['windows']):
        a=plan(cfg,i,worlds,mass,offers,spent,last,anchor,state,cal)
        receipt=json.loads(w['receipt'])
        check(receipt,a)
        assert receipt['probabilities']==a['probabilities']
        assert receipt['probabilities'][receipt['selected']]>0
        r,y,hit,rescue,work=native(w,i,a,c,ids)
        assert work<=a['budget']['maxCredits']+1e-12
        act=r['decision']
        last=act['id']
        picked=S.index(act['chosenModel'])
        first=S.index(a['ordered'][0])
        truth=[int(y[k]) for k in S]
        paid=int(a['enable'])
        spent+=paid
        assert spent<=1
        labels=[None,None]
        labels[picked]=y[S[picked]]
        sources=[last]
        extra=bool(paid and first!=picked)
        q=r['information']['decision']
        learning=mode!='static' and (i<32 or mode not in ('frozen','reset'))
        if i>=32 and paid and mode=='masked':
            labels=[None,None]
            labels[first]=y[S[first]]
            if extra:sources=[q['id']]
        elif extra:
            labels[first]=y[S[first]]
            sources.append(q['id'])
        if not learning:
            labels=[None,None]
            sources=[]
        if mode=='shuffle' and i>=32 and c['swaps'][i]:
            labels.reverse()
        feedback=dict(decisionId=last,priorId=r['priorDecision']['id'],queryId=q['id'],
            operationId=r['operationId'],attempts=paid,observedAt=a['at']+1000,sources=sources,labels=labels)
        if i>=32:
            p=a['retention']
            ref=p['reference']
            metrics=totals['eval']
            observed=[None,None]
            for k in {picked,first} if paid else {picked}:observed[k]=bool(truth[k])
            metrics.update(dict(visibleLog=-log(old.observe(receipt['joint'],observed))))
            if learning:
                retained,mass=step(worlds,state,labels)
                feedback['retained']=retained
                for k,v in enumerate(retained['likelihoods']):
                    check(v,old.observe(p['forecasts'][k],labels))
                    losses[k]-=log(v)
                check(retained['predictive'],old.observe(p['joint'],labels))
                netLoss-=log(retained['predictive'])
                check(netLoss,-log(fsum(exp(-v) for v in losses)/len(losses)))
                assert netLoss<=min(losses)+log(len(losses))+1e-11
                events.append([i,retained['probabilities']])
            timing=receipt['timing']
            rank=p['preferred']
            actual=gain(truth,rank)
            metrics.update(dict(integrated=expected(truth,rank,False)+paid*actual))
            if i%4==0:
                metrics.update(dict(early=paid,firstGain=actual))
                for key in ('raw','adjusted'):
                    err=timing[key]-actual
                    metrics.update({key+'Bias':err,key+'Mse':err**2})
                if mode=='timed':
                    proj=timing['projection']
                    def classify(v):return 0 if abs(v)<=1e-10 else (1 if v>0 else -1)
                    metrics['preferenceFlips']+=int(classify(proj['baseline'])!=classify(timing['advantage']))
                    metrics['drawFlips']+=int(paid!=int(timing['draw']<GRID*(4+3*classify(proj['baseline']))/8))
            if mode=='timed' and paid:
                prior=cal[timing['bin']]
                v=estimate(labels,rank)
                feedback['liftSample']=v
                prior['observed']+=v
                prior['predicted']+=timing['raw']
                prior['count']+=1
                metrics.update(dict(estimate=v,pairedGain=actual,correctedForecast=timing['adjusted']))
            if i%4>=2:
                frozen=ref^int(c['draws'][i][1]>=old.HI)
                regret=hit-truth[frozen]
                metrics.update(dict(unpaidGoals=hit,conditional=H*truth[first]+(1-H)*truth[1-first],
                    changes=int(first!=ref),wins=int(regret>0),losses=int(regret<0),ties=int(first!=ref and not regret)))
            elif paid:
                metrics.update(dict(probeHits=hit,extra=int(extra)))
        check(w['result'],feedback)
        if learning:
            if i<32:mass=old.posterior(worlds,mass,labels)
            offers=(offers+[a['gross']])[-16:]
        if i==31:anchor=old.predictor(worlds,mass)
        if i>=31 and mode=='reset':mass,offers=[1/len(worlds)]*len(worlds),[]
        if i==31:
            state=init(mode,mass)
            losses=[0.]*len(state['kernels'])
        if i%4==3:
            assert spent==int(i<32 or mode!='noRead')
            spent=0
        if (i+1)%32==0:
            check(next(checks),dict(version='paired-timing.v1',cfg=cfg,cursor=i+1,weights=mass,
                anchor=anchor,calibration=cal,retention=state,logOdds=0,offers=offers,spent=0,previous=last,pending=None))
        m=w['meter']
        assert all(isfinite(m[k]) and m[k]>=meter[k] for k in meter)
        cpu=(m['user']-meter['user']+m['system']-meter['system'])/1000
        wall=m['wall']-meter['wall']
        meter=m
        cost=work+.001*cpu+.0001*wall
        z=int(y['s0'])*2+int(y['s1'])
        discord=int(z in (1,2))
        def brier(s):return (receipt['forecasts'][s]-y[s])**2
        totals[a['phase']].update(dict(actions=1,reads=paid,pairs=int(extra),hits=hit,rescues=rescue,credits=cost,
            net=10*hit-cost,logicalNet=10*hit-work,cpuMs=cpu,wallMs=wall,tokens=0,
            paidForecast=(receipt['gross']/10.5)*paid,logLoss=-log(receipt['joint'][z]),
            discordant=discord,discordanceBrier=(receipt['discordance']-discord)**2,
            brier0=brier('s0'),brier1=brier('s1'),brier=(brier('s0')+brier('s1'))/2))
        path.append([first,paid,picked,hit,rescue,int(extra)])
    assert next(checks,None) is None
    return dict(**totals,path=path,events=events,kernels=state['kernels'],
        componentLoss=losses if mode in ACTIVE else None,
        mixtureLoss=netLoss if mode in ACTIVE else None,
        finalWeights=state['probabilities'])


def summary(rows,arms):
    out={}
    for k in arms:
        totals=Counter()
        for row in rows:totals.update(row['scores'][k]['eval'])
        for name in ('wins','losses','ties','changes','unpaidGoals'):totals[name]+=0
        for name in ('logLoss','discordanceBrier','brier','brier0','brier1'):
            totals[name]/=totals['actions']
        totals['visibleLog']/=totals['actions']
        totals['unpaidWindows']=32*len(rows)
        for v in ('rawMse','adjustedMse','rawBias','adjustedBias'):totals[v]/=len(rows)*16
        out[k]=dict(totals)
    return out


def grade():
    data,spec=load()
    arms=spec['arms']
    rows=[]
    ids=set()
    files=set()
    meta={r['key']:r for r in spec['cases']}
    for c in data['cases']:
        scores={}
        for k in arms:
            file=HERE/'traces'/(c['key']+'-'+k+'.json.gz')
            files.add(file.name)
            with gzip.open(file) as f:t=json.load(f)
            cfg=config(c,k,t['cfg']['series'])
            try:s=score(k,c,cfg,t,ids)
            except Exception:
                print(file.name,flush=True)
                raise
            for name,cap in spec['cap'].items():
                assert s['eval'][name]+s['train'][name]<=cap
            assert s['train']['reads']==8 and s['eval']['reads']==(0 if k=='noRead' else 16)
            scores[k]=s
        assert all(scores[k]['path'][:32]==scores['timed']['path'][:32] for k in arms if k!='static')
        for k in arms:
            v=scores[k]['eval']
            assert v['unpaidGoals']-scores['frozen']['eval']['unpaidGoals']==v['wins']-v['losses'] or k=='static'
        m=meta[c['key']]
        rows.append(dict(key=c['key'],source=m['source'],order=m['order'],repeat=m['repeat'],scores=scores))
    assert files=={p.name for p in (HERE/'traces').iterdir()}
    out=summary(rows,arms)
    for k,v in out.items():print(k,v)
    v=out['timed']
    calibrated=v['adjustedMse']<v['rawMse'] and abs(v['adjustedBias'])<abs(v['rawBias'])
    timing=all(v[key]>out[k][key]+1e-10 for k in ('raw','early','late','uniform','noRead')
        for key in ('net','logicalNet'))
    learning=all(v['unpaidGoals']>out[k]['unpaidGoals'] for k in ('masked','frozen','reset','shuffle','static','noRead'))
    def by(field):
        return {str(i):summary([r for r in rows if r[field]==i],arms) for i in sorted({r[field] for r in rows})}
    loo={str(i):summary([r for r in rows if r['source']!=i],arms) for i in data['eligible']}
    robust=all(r['timed']['logicalNet']>r['uniform']['logicalNet']+1e-10 for r in loo.values())
    primary=len(data['eligible'])>=3 and calibrated and timing and learning and robust
    return dict(leaveOneOut=loo,robust=robust,protocol=PROTOCOL,inputs=INPUTS,pooled=out,sources=by('source'),repeats=by('repeat'),
        orders=by('order'),primary=primary,calibrated=calibrated,timing=timing,learning=learning,
        passes=primary,promotion=False,paths=rows)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    result=grade()
    file=HERE/'scores.json'
    if sys.argv[1:]==['--record']:
        with file.open('x',encoding='utf8',newline='\n') as f:json.dump(result,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:] and json.loads(file.read_bytes())==result
        for name,digest in json.loads((HERE/'binding.json').read_bytes()).items():
            raw=(HERE.parents[3]/name).read_bytes()
            if sha(raw)!=digest and not name.endswith('.gz'):
                raw=raw.replace(b'\r\n',b'\n')
                if sha(raw)!=digest:raw=raw.replace(b'\n',b'\r\n')
            assert sha(raw)==digest,name
