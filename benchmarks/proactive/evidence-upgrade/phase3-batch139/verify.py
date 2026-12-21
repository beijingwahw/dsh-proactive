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
INPUTS='36ecefb5bed0b5d87815a9bd23ce9a9551b26555d3a767ad4329046b71774974'


PROFILE='4b2d5ee02e0ba92ad1c23f01cedd633e82e0b6d856f989b8f37b3f560d26b797'
PROFILE_139='26673f3e666e2e9f4e5b8153bc6ff2dcc73d2ff49c083cad2de204aa7461bb81'
training=(HERE/'fit.json').read_bytes()
assert sha(training)==PROFILE_139
TABLE=json.loads(training)['table']
profile=(HERE.parent/'phase3-batch138'/'fit.json').read_bytes()
assert sha(profile)==PROFILE
FIT=json.loads(profile)['winners']


def load():
    raw=(HERE/'inputs.json').read_bytes()
    assert sha(raw)==INPUTS and json.loads(raw)==inputs.materialize()
    return json.loads(raw),inputs.spec()


def first(p,tie=0):
    return tie if abs(p[1]-p[2])<=1e-12 else int(p[1]>p[2])


KERNELS=['stay','standard','fast','level','left','right','swap']
ACTIVE={'reserve','transfer','pooled','calibrated','now','ignoreCost','fixed','adapt','masked','shuffle','noRead'}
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


CAPPED={'reserve','transfer','pooled','calibrated','now','ignoreCost','fixed','masked','shuffle','noRead'}


LEARNED=CAPPED-{'reserve','fixed','transfer'}


def value(offers,n,units):
    # Explicit two outcomes, verified hit returns the entire stake.
    # Tabulate all remaining horizons without the in-place TS recurrence.
    if not offers or units==0:return 0.
    prev=[0.]*(units+1)
    for _ in range(n):
        curr=[0.]
        for b in range(1,units+1):
            def paid(o):
                return o['gain']+(1-o['miss'])*prev[b]+o['miss']*prev[b-1]
            curr.append(fsum(max(prev[b],paid(o)) for o in offers)/len(offers))
        prev=curr
    return prev[-1]-prev[-2]


def decision(cfg,i,q,rank,ref,before,state,worlds):
    mode,phase=cfg['mode'],cfg['phase']
    coin=cfg['coins'][(i-32)//4] if i%4==phase and mode!='noRead' else None
    future=sum(mode=='noRead' or t%4!=phase for t in range(i+1,96))
    active=mode in CAPPED and coin is None
    def rate(k):return fsum(p*expected(bits,k,False) for p,bits in zip(q,BITS))
    best,base=rate(rank),rate(ref)
    offer=dict(gain=max(0.,best-base),miss=1-best) if rank!=ref else dict(gain=0.,miss=0.)
    n=before['remaining']
    info=None
    price=0.
    advantage=None
    if mode=='transfer':
        support=fsum(p for p,w in zip(state['probabilities'],state['states'],strict=True)
                     if first(old.predictor(worlds,w),ref)!=ref)
        branch=int(support>=2/3-1e-12)
        cents=FIT['transfer'][branch]
        info=dict(id=PROFILE,source='transfer',support=support,branch=branch,cents=cents)
        if active and n:price=cents/100
    elif mode in ('fixed','reserve') and active and n:
        price=.1 if mode=='fixed' else value(before['offers'],future,n)
    accept=active and rank!=ref and n>0 and best-base-price*(1-best)>1e-12
    if mode in LEARNED:
        source=mode if mode in ('now','pooled','ignoreCost') else 'calibrated'
        reason='inspection' if coin is not None else 'same' if rank==ref else 'exhausted' if n==0 else 'candidate'
        cell=score=None
        row={}
        if reason=='candidate':
            stay=state['states'][state['kernels'].index('stay')]
            stable=first(old.predictor(worlds,stay),ref)==rank
            cell=3*int(stable)+sum(best-base>=z-1e-12 for z in (.05,.15))
            row=TABLE[cell]
            if row['sources']>=6:score=row[source]
        accept=score is not None and score>1e-12
        advantage=dict(id=PROFILE_139,source=source,reason=reason,bin=cell,score=score,
            sources=row.get('sources',0),events=row.get('events',0),mean=row.get('mean'))
    preferred=ref if active and not accept else rank
    j=preferred if coin is None else int(coin>=GRID//2)
    return dict(version='unpaid-loss.v1',transfer=info,advantage=advantage,phase=phase,reference=ref,proposal=rank,first=j,draw=coin,
        preferred=preferred,guarded=mode in CAPPED,counts=active,accept=accept,base=base,candidate=best,
        offer=offer,future=future,price=price,before=before)


def plan(cfg,i,worlds,mass,offers,spent,last,anchor,state,bank):
    mode=cfg['mode']
    a=old.plan('track',cfg,i,worlds,mass,offers,spent,last,anchor,[0]*3)
    a['version']='paired-advantage.v1/'+mode
    if i<32:return a
    a.pop('comparison')
    ref=first(anchor)
    q=old.predictor(worlds,mass)
    check(q,a['joint'])
    rank=first(q,0 if mode in ('reset','static') else ref)
    routePlan=decision(cfg,i,q,rank,ref,bank,state,worlds)
    coin=routePlan['draw']
    paid=coin is not None
    a.update(reserve=routePlan,enable=paid,assumption='fixed revisions, same paid schedule and draws, coupled unpaid hit deficit',wait=0)
    j=routePlan['first']
    p=.5
    a['retention']=dict(version='conditional-transitions.v1',reference=ref,preferred=rank,
        first=j,draw=coin,grid=GRID,probabilities=state['probabilities'],kernels=state['kernels'],
        forecasts=[old.predictor(worlds,w) for w in state['states']],joint=q)
    rank=routePlan['preferred']
    u,v=S[j],S[1-j]
    def success(role,inspect):
        total=0
        for cell,z in enumerate(q):
            bits=(cell>>1,cell&1)
            same=H if not inspect or bits[role] else L
            total+=z*(same*bits[role]+(1-same)*bits[role^1])
        return total
    gross=10.5*(p*success(0,True)+(1-p)*success(1,True)-success(rank,False))
    a.update(ordered=[u,v],actionLaw=dict(base={u:H,v:1-H},redirect={u:L,v:1-L}),
        gross=gross,net=gross-.4,predictedHits={'none':success(rank,False)})
    a.update(candidates=['none'],probabilities={'none':1},selected='inspect:'+u if paid else 'none')
    if paid:
        a.update(candidates=['none','inspect:s0','inspect:s1'],
            probabilities={'none':0,'inspect:s0':p,'inspect:s1':1-p})
        for k in range(2):a['predictedHits']['inspect:'+S[k]]=success(k,True)
    return a


def config(c,mode,series):
    cfg=dict(tenantId='paired',series=series,firstAt=10000,mode=mode,scopes=S,
        rule='paired-advantage.v1',coins=c['coins'],phase=c['phase'])
    if mode=='shuffle':cfg['swaps']=c['swaps']
    return cfg


def score(mode,c,cfg,t,ids,reference=None):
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
    bank=dict(remaining=4,offers=[])
    records=[]
    delta=grossLoss=peak=0
    losses=[]
    netLoss=0.
    totals={'train':Counter(),'eval':Counter()}
    path=[]
    events=[]
    meter=dict(user=0,system=0,wall=0.)
    checks=iter(t['checkpoints'])
    for i,w in enumerate(t['windows']):
        a=plan(cfg,i,worlds,mass,offers,spent,last,anchor,state,bank)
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
            proposal=a['reserve']
            charge=int(proposal['accept'] and not hit)
            assert not proposal['counts'] or proposal['accept']==(first!=ref)
            history=bank['offers']
            if proposal['counts']:history=(history+[proposal['offer']])[-16:]
            bank=dict(remaining=bank['remaining']-charge,offers=history)
            assert bank['remaining']>=0
            feedback['debit']=dict(charge=charge,after=bank)
            # Compare every arm, including the untrained static policy,
            # against the paired frozen order. Never pass it to the actor.
            if reference is not None and mode!='static':assert ref==reference
            baseline=(ref if reference is None else reference)^int(c['draws'][i][1]>=old.HI)
            if not paid:
                # Verify the every-prefix bound on all unpaid tasks. This
                # includes the 16 extra noRead tasks, unlike pooled scoring.
                difference=hit-truth[baseline]
                delta+=difference
                grossLoss+=int(difference<0)
                peak=max(peak,-delta)
                assert mode not in CAPPED or grossLoss<=4-bank['remaining']<=4
            records.append(dict(t=i,remaining=bank['remaining'],charge=charge,
                advantage=delta,losses=grossLoss,peak=peak,read=bool(paid)))
            if i%4!=cfg['phase']:
                assert not paid
                frozen=baseline
                regret=hit-truth[frozen]
                metrics.update(dict(unpaidGoals=hit,conditional=H*truth[first]+(1-H)*truth[1-first],
                    changes=int(first!=ref),wins=int(regret>0),losses=int(regret<0),ties=int(first!=ref and not regret)))
            elif paid:
                metrics.update(dict(probeHits=hit,extra=int(extra)))
            if proposal['counts']:
                metrics.update(dict(debits=charge,accepted=int(proposal['accept']),offered=int(proposal['proposal']!=ref)))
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
            check(next(checks),dict(version='paired-advantage.v1',cfg=cfg,cursor=i+1,weights=mass,
                anchor=anchor,reserve=bank,retention=state,logOdds=0,offers=offers,spent=0,previous=last,pending=None))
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
    return dict(**totals,path=path,records=records,events=events,kernels=state['kernels'],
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
        totals['unpaidWindows']=48*len(rows)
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
        with gzip.open(HERE/'traces'/(c['key']+'-frozen.json.gz')) as f:
            reference=first(json.load(f)['checkpoints'][0]['anchor'])
        for k in arms:
            file=HERE/'traces'/(c['key']+'-'+k+'.json.gz')
            files.add(file.name)
            with gzip.open(file) as f:t=json.load(f)
            cfg=config(c,k,t['cfg']['series'])
            try:s=score(k,c,cfg,t,ids,reference)
            except Exception:
                print(file.name,flush=True)
                raise
            for name,cap in spec['cap'].items():
                assert s['eval'][name]+s['train'][name]<=cap
            assert s['train']['reads']==8 and s['eval']['reads']==(0 if k=='noRead' else 16)
            scores[k]=s
        assert all(scores[k]['path'][:32]==scores['calibrated']['path'][:32] for k in arms if k!='static')
        for k in arms:
            v=scores[k]['eval']
            assert v['unpaidGoals']-scores['frozen']['eval']['unpaidGoals']==v['wins']-v['losses']
            for j,record in enumerate(scores[k]['records'],32):
                step=scores[k]['path'][j]
                frozen=scores['frozen']['path'][j]
                if record['read']:
                    assert step==frozen
                elif k!='noRead':
                    assert frozen[0]==reference
                    y=c['values'][j][frozen[2]]
                    assert frozen[3]==int(0<=y<=1000)
                    prior=scores[k]['records'][j-33]['advantage'] if j>32 else 0
                    assert record['advantage']==prior+step[3]-frozen[3]
        # No positive cell in the frozen fit: assert equality of actions
        # with the actual frozen trajectory, even when posteriors disagree.
        for k in LEARNED-{'noRead'}:
            if all(r.get(k if k in ('now','pooled','ignoreCost') else 'calibrated',0)<=0 for r in TABLE):
                check(scores[k]['path'],scores['frozen']['path'])
                assert scores[k]['eval']['debits']==0
        m=meta[c['key']]
        rows.append(dict(key=c['key'],source=m['source'],order=m['order'],repeat=m['repeat'],phase=m['phase'],scores=scores))
    assert files=={p.name for p in (HERE/'traces').iterdir()}
    out=summary(rows,arms)
    for k,v in out.items():print(k,v)
    v=out['calibrated']
    baselines=['frozen','adapt','reserve','fixed','transfer']
    net=all(v[key]>out[k][key]+1e-10 for k in baselines for key in ('net','logicalNet'))
    utility=all(v[key]>out[k][key]+1e-10 for k in arms if k!='calibrated'
        for key in ('unpaidGoals','conditional'))
    def by(field):
        return {str(i):summary([r for r in rows if r[field]==i],arms) for i in sorted({r[field] for r in rows})}
    loo={str(i):summary([r for r in rows if r['source']!=i],arms) for i in data['eligible'] if len(data['eligible'])>1}
    phases=by('phase')
    robust=all(r['calibrated']['unpaidGoals']>r['frozen']['unpaidGoals'] for r in [*loo.values(),*phases.values()])
    majority=sum(r['calibrated']['unpaidGoals']>r['frozen']['unpaidGoals'] for r in by('source').values())*2>len(data['eligible'])
    primary=len(data['eligible'])>=4 and net and utility and robust and majority
    risk={}
    for k in arms:
        ends=[r['scores'][k]['records'][-1] for r in rows]
        risk[k]=dict(peak=max(r['peak'] for r in ends),over=sum(r['peak']>4 for r in ends),
            worstLosses=max(r['losses'] for r in ends),exhausted=sum(r['remaining']==0 for r in ends))
    return dict(leaveOneOut=loo,majority=majority,phaseAndLeaveOut=robust,protocol=PROTOCOL,inputs=INPUTS,pooled=out,sources=by('source'),
        phases=phases,orders=by('order'),risk=risk,primary=primary,net=net,utility=utility,promotion=False,paths=rows)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    result=grade()
    file=HERE/'scores.json'
    if sys.argv[1:]==['--record']:
        with file.open('x',encoding='utf8',newline='\n') as f:json.dump(result,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:]
        check(json.loads(file.read_bytes()),json.loads(json.dumps(result,allow_nan=False)))
        for name,digest in json.loads((HERE/'binding.json').read_bytes()).items():
            raw=(HERE.parents[3]/name).read_bytes()
            if sha(raw)!=digest and not name.endswith('.gz'):
                raw=raw.replace(b'\r\n',b'\n')
                if sha(raw)!=digest:raw=raw.replace(b'\n',b'\r\n')
            assert sha(raw)==digest,name
