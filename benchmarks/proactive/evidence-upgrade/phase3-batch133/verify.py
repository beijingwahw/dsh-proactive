"""Offline evaluation on archived, pre-action receipts. Reuse the native
file verifier, reconstruct adaptive filtering by enumerating observation symbols.
"""
import json,gzip,sys,importlib.util
from itertools import product
from math import prod,exp,log,fsum,isfinite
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
INPUTS='1fe08538f3e2775dcdd7e51dd68948f84a343f988851071cbe270afaff31392a'


def load():
    raw=(HERE/'inputs.json').read_bytes()
    assert sha(raw)==INPUTS and json.loads(raw)==inputs.materialize()
    return json.loads(raw),inputs.spec()


def first(p,tie=0):
    return tie if abs(p[1]-p[2])<=1e-12 else int(p[1]>p[2])


KERNELS=['stay','standard','fast','level','left','right','swap']
ACTIVE={'guard','minimax','legacy','average','adapt','prior','masked','shuffle','noRead','adaptNone'}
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


def orientation(bits,anchor,mode):
    # Independent renewal calculation: enumerate last change locations.
    # Z[j] integrates all earlier partitions, retaining the likelihood of
    # each possible final suffix rather than stepping a posterior filter.
    share=anchor[1]/(anchor[1]+anchor[2])
    strength=0 if mode in ('fresh','reset') else 3
    base=(1+strength*share,1+strength*(1-share))
    evidence=[1.]
    rows=[dict(weight=1.,right=base[0],left=base[1])]
    for end in range(1,len(bits)+1):
        rows=[]
        for start in range(end+1):
            a,b=base if not start else (1.,1.)
            suffix=bits[max(0,start-1):end]
            right=sum(suffix)
            left=len(suffix)-right
            # Beta-binomial integral for this specific ordered suffix.
            likelihood=prod(a+j for j in range(right))*prod(b+j for j in range(left))/prod(a+b+j for j in range(len(suffix)))
            prefix=evidence[start-1]/8 if start else 1.
            weight=prefix*(7/8)**(end-start)*likelihood
            rows.append(dict(weight=weight,right=a+right,left=b+left))
        evidence.append(fsum(r['weight'] for r in rows))
        for r in rows:r['weight']/=evidence[-1]
    return rows


def predict_orientation(bits,anchor,mode):
    rows=orientation(bits,anchor,mode)
    return 1/16+7/8*fsum(r['weight']*r['right']/(r['right']+r['left']) for r in rows)


LEARN={'minimax','legacy','prior','masked','shuffle','noRead'}
PASS=1/(1+(2-H)**.5)
B=(2-H*PASS)/(2-H)


def quote_gap(mode,anchor,world,bits,totals):
    q=world['joint']
    a,b=anchor[1]-anchor[2],q[1]-q[2]
    coeff=dict(pass_=PASS,fail=B,pair=B)
    if mode=='prior':
        # Solve minimum weighted L2 subject to the discordant-cell
        # constraint. The agreement cells cancel by role reflection.
        d=q[1]+q[2]
        cost=[H*(q[3]+d/2),L*(q[0]+d/2),d*(1-(H+L)/2)]
        row=[H/2,L/2,1-(H+L)/2]
        inv=[x/y for x,y in zip(row,cost)]
        z=fsum(x*y for x,y in zip(row,inv))
        coeff=dict(zip(('pass_','fail','pair'),[x/z for x in inv]))
    coeff['pass']=coeff.pop('pass_')
    if mode in ('masked','legacy'):coeff=None
    radius={'masked':1,'legacy':1.5,'prior':2}.get(mode,B)
    rate=1/(2*radius**2)
    if mode in LEARN:
        f=exp(-rate*totals['frozen'])
        g=exp(-rate*totals['adaptive'])
        weight=g/(f+g)
        def logmass(x):
            return log(f*exp(-rate*(a-x)**2)+g*exp(-rate*(b-x)**2))
        estimate=(logmass(radius)-logmass(-radius))*radius/2
    else:
        weight=.5 if mode=='average' else 1
        estimate=(1-weight)*a+weight*b
    ref=world['reference']
    proposal=world['preferred']
    preferred=proposal
    if mode in LEARN or mode=='average':
        preferred=ref if abs(estimate)<=1e-12 else int(estimate>0)
    if mode=='guard':
        p=predict_orientation(bits,anchor,mode)
        direction=ref if abs(2*p-1)<=1e-12 else int(p>.5)
        if direction!=proposal:preferred=ref
    draw=world['draw']
    method={'legacy':'probe.v1','masked':'inspection','prior':'prior'}.get(mode,'minimax')
    return dict(version='contrast-aggregation.v1',method=method,learn=mode in LEARN,reference=ref,
        proposal=proposal,preferred=preferred,draw=draw,first=preferred if draw is None else int(draw>=GRID/2),
        frozen=a,adaptive=b,coefficients=coeff,totals=totals.copy(),radius=radius,weight=weight,estimate=estimate)


def sample(plan,first,labels):
    assert labels[first] is not None
    if plan['method']=='inspection':return (2*first-1)*(2*labels[first]-1)
    c=plan['coefficients']
    if c is None:
        # Legacy: equal singleton magnitudes, solve for the paired term.
        c={'pass':.5,'fail':.5,'pair':(1-(H+L)/4)/(1-(H+L)/2)}
    if None in labels:return (2*first-1)*(c['pass'] if labels[first] else -c['fail'])
    return (int(labels[1])-int(labels[0]))*c['pair']


def variances(plan):
    out=[]
    for y in product((0,1),repeat=2):
        mean=mse=0.
        d=y[1]-y[0]
        for role in (0,1):
            keep=H if y[role] else L
            for k,prob in ((role,keep),(1-role,1-keep)):
                seen=[x if j in (role,k) else None for j,x in enumerate(y)]
                z=sample(plan,role,seen)
                assert abs(z)<=plan['radius']+1e-12
                mean+=z*prob/2
                mse+=(z-d)**2*prob/2
        check(mean,float(d))
        out.append(mse)
    return out


def update(plan,role,labels):
    z=sample(plan,role,labels)
    before=plan['totals']
    totals=dict(count=before['count']+1)
    for field,key in [('frozen','frozen'),('adaptive','adaptive'),('combined','estimate')]:
        totals[field]=before[field]+(z-plan[key])**2
    scale=2*plan['radius']**2
    # Stronger mix-loss certificate in every observed prefix.
    ceiling=-scale*log((exp(-totals['frozen']/scale)+exp(-totals['adaptive']/scale))/2)
    assert totals['combined']<=ceiling+1e-10
    assert ceiling<=min(totals['adaptive'],totals['frozen'])+scale*log(2)+1e-10
    return dict(sample=z,totals=totals)


def plan(cfg,i,worlds,mass,offers,spent,last,anchor,state,bits,totalsGap):
    mode=cfg['mode']
    a=old.plan('track',cfg,i,worlds,mass,offers,spent,last,anchor,[0]*3)
    a['version']='paired-contrast.v1/'+mode
    if i<32:return a
    a.pop('comparison')
    ref=first(anchor)
    q=old.predictor(worlds,mass)
    check(q,a['joint'])
    rank=first(q,0 if mode in ('track','reset','static') else ref)
    if mode in ('noRead','adaptNone'):a.update(enable=False,selected='none')
    paid=a['enable']
    coin=cfg['coins'][(i-32)//4] if paid else None
    j=int(coin>=GRID//2) if paid else rank
    a['retention']=dict(version='conditional-transitions.v1',reference=ref,preferred=rank,
        first=j,draw=coin,grid=GRID,probabilities=state['probabilities'],kernels=state['kernels'],
        forecasts=[old.predictor(worlds,w) for w in state['states']],joint=q)
    contrast=quote_gap(mode,anchor,a['retention'],bits,totalsGap)
    a['contrast']=contrast
    rank=contrast['preferred']
    j=contrast['first']
    if mode=='guard':
        prob=predict_orientation(bits,anchor,mode)
        direction=ref if abs(2*prob-1)<=1e-12 else int(prob>.5)
        a['ranking']=dict(version='discordant-order.v1',events=len(bits),restart=1/8,right=prob,reference=ref,
            proposal=contrast['proposal'],direction=direction,preferred=rank,first=j,draw=coin)
    a.update(assumption='fixed revisions, independent role and action draws, complete verification',
        wait=0,probabilities={'none':1},candidates=['none'])
    u,v=S[j],S[1-j]
    def success(role,inspect):
        total=0
        for cell,z in enumerate(q):
            bits=(cell>>1,cell&1)
            same=H if not inspect or bits[role] else L
            total+=z*(same*bits[role]+(1-same)*bits[role^1])
        return total
    gross=10.5*((success(0,True)+success(1,True))/2-success(rank,False))
    a.update(ordered=[u,v],actionLaw=dict(base={u:H,v:1-H},redirect={u:L,v:1-L}),
        gross=gross,net=gross-.4,predictedHits={'none':success(rank,False)})
    if paid:
        a.update(candidates=['none','inspect:s0','inspect:s1'],selected='inspect:'+u,
            probabilities={'none':0,'inspect:s0':.5,'inspect:s1':.5})
        for k in range(2):a['predictedHits']['inspect:'+S[k]]=success(k,True)
    return a


def config(c,mode,series):
    cfg=dict(tenantId='paired',series=series,firstAt=10000,mode=mode,scopes=S,
        rule='paired-contrast.v1',coins=c['coins'])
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
    bits=[]
    totalsGap=dict(count=0,frozen=0.,adaptive=0.,combined=0.)
    losses=[]
    netLoss=0.
    totals={'train':Counter(),'eval':Counter()}
    path=[]
    events=[]
    meter=dict(user=0,system=0,wall=0.)
    checks=iter(t['checkpoints'])
    for i,w in enumerate(t['windows']):
        a=plan(cfg,i,worlds,mass,offers,spent,last,anchor,state,bits,totalsGap)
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
            rank=receipt['contrast']
            delta=truth[1]-truth[0]
            metrics.update(dict(gapMse=(rank['estimate']-delta)**2,worldGapMse=(rank['adaptive']-delta)**2,
                anchorGapMse=(rank['frozen']-delta)**2,weight=rank['weight']))
            if mode=='guard':
                winner=int(labels[1]) if None not in labels and labels[0]!=labels[1] else None
                feedback['winner']=winner
                if winner is not None:bits.append(winner)
            if mode in LEARN and paid:
                role=first^(c['swaps'][i] if mode=='shuffle' else 0)
                obs=update(a['contrast'],role,labels)
                feedback['observation']=obs
                totalsGap=obs['totals']
                risks=variances(a['contrast'])
                metrics.update(dict(evidence=1,singletons=int(None in labels),sample=obs['sample'],
                    trueGap=delta,realizedError=(obs['sample']-delta)**2,variance=risks[truth[0]*2+truth[1]],
                    worstVariance=max(risks),boundSlack=min(totalsGap['frozen'],totalsGap['adaptive'])+
                    2*rank['radius']**2*log(2)-totalsGap['combined']))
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
            if i%4!=0:
                # Replay a single alternative order on the *same* history.
                alt=rank['proposal']
                other=truth[alt^int(c['draws'][i][1]>=old.HI)]
                metrics.update(dict(vetoes=int(first!=alt),vetoGain=hit-other,blockedWins=int(other>hit),
                    avoidedLosses=int(other<hit),integratedDelta=(2*H-1)*(truth[first]-truth[ref])))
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
            assert spent==int(i<32 or mode not in ('noRead','adaptNone'))
            spent=0
        if (i+1)%32==0:
            check(next(checks),dict(version='paired-contrast.v1',cfg=cfg,cursor=i+1,weights=mass,
                anchor=anchor,contrasts=totalsGap,**({'orientation':orientation(bits,anchor,mode)} if mode=='guard' else {}),retention=state,logOdds=0,offers=offers,spent=0,previous=last,pending=None))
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
    return dict(**totals,contrastLoss=totalsGap,path=path,events=events,kernels=state['kernels'],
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
        for field in ('gapMse','worldGapMse','anchorGapMse','weight'):totals[field]/=totals['actions']
        for field in ('realizedError','variance','worstVariance'):
            totals[field]=totals[field]/totals['evidence'] if totals['evidence'] else None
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
            assert s['train']['reads']==8 and s['eval']['reads']==(0 if k in ('noRead','adaptNone') else 16)
            scores[k]=s
        assert all(scores[k]['path'][:32]==scores['adapt']['path'][:32] for k in arms if k!='static')
        for k in arms:
            v=scores[k]['eval']
            assert v['unpaidGoals']-scores['frozen']['eval']['unpaidGoals']==v['wins']-v['losses'] or k=='static'
            if k not in ('noRead','adaptNone'):
                assert scores[k]['path'][32::4]==scores['frozen']['path'][32::4]
        m=meta[c['key']]
        rows.append(dict(key=c['key'],source=m['source'],order=m['order'],repeat=m['repeat'],scores=scores))
    assert files=={p.name for p in (HERE/'traces').iterdir()}
    out=summary(rows,arms)
    for k,v in out.items():print(k,v)
    net=all(out['minimax'][key]>out[k][key]+1e-10 for k in arms if k!='minimax'
        for key in ('net','logicalNet'))
    conditional=all(out['minimax'][key]>out[k][key]+1e-10 for key in ('unpaidGoals','conditional') for k in ('adapt','frozen'))
    def by(field):
        return {str(i):summary([r for r in rows if r[field]==i],arms) for i in sorted({r[field] for r in rows})}
    loo={str(i):summary([r for r in rows if r['source']!=i],arms) for i in data['eligible']}
    robust=all(v['minimax']['unpaidGoals']>v[k]['unpaidGoals'] for v in loo.values() for k in ('adapt','frozen'))
    gap=all(out['minimax']['gapMse']<out[k]['gapMse'] for k in ('adapt','frozen'))
    primary=len(data['eligible'])==3 and net and conditional and robust and gap
    return dict(leaveOneOut=loo,robust=robust,protocol=PROTOCOL,inputs=INPUTS,pooled=out,sources=by('source'),repeats=by('repeat'),
        orders=by('order'),primary=primary,conditional=conditional,
        net=net,gap=gap,promotion=False,paths=rows)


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
