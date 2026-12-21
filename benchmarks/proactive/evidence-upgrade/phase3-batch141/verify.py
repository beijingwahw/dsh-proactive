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
INPUTS='4cf660415542e128d75a80aa3a894a95f882ad0d0926f84f02d07379b970ebfd'


def load():
    raw=(HERE/'inputs.json').read_bytes()
    assert sha(raw)==INPUTS and json.loads(raw)==inputs.materialize()
    return json.loads(raw),inputs.spec()


def first(p,tie=0):
    return tie if abs(p[1]-p[2])<=1e-12 else int(p[1]>p[2])


KERNELS=['stay','standard','fast','level','left','right','swap']
ACTIVE={'acquire','myopic','impact','tree','entropy','fair','uniform','noRead','masked','shuffle'}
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


from functools import lru_cache
try:
    from math import sumprod
except ImportError:
    from operator import mul
    def sumprod(a,b):return fsum(map(mul,a,b))


@lru_cache(None)
def likelihoods():
    worlds=old.states(False)
    # Sparse transition matrices and complete outcome words. Keep only
    # their probabilities, then integrate all observationally equivalent
    # words before scoring a decision.
    def kernel(name):
        laws=[(1.,)*75]
        for _ in range(4):
            future=[[fsum(p*row[j] for j,p in dst) for dst in MATRICES[name]] for row in laws]
            laws=[tuple(v*q[z] for v,q in zip(after,worlds)) for z in range(4) for after in future]
        return laws
    return [sum(rows,()) for rows in zip(*map(kernel,KERNELS))]


def project(state):
    assert state['kernels'] in (KERNELS,['stay'])
    weights=tuple(p*w for p,row in zip(state['probabilities'],state['states']) for w in row)
    law=[sumprod(weights,r[:len(weights)]) for r in likelihoods()]
    check(fsum(law),1.)
    return law


def acquisition(mode,state,rank,ref,draw):
    locked=mode in ('frozen','reset','static')
    path=project(state)
    def bit(z,j):return BITS[z][j]
    def observe(z,k,j):
        return tuple(y if t in (k,j) else None for t,y in enumerate(BITS[z]))
    def order(w,width):
        if locked:return rank
        return first([fsum(w[i*width:(i+1)*width])/fsum(w) for i in range(4)],ref)
    def branch(k):
        posterior={}
        first=k if k is not None else rank
        terms=[]
        for z in range(4):
            ys=BITS[z]
            pr=H if k is None or ys[k] else L
            terms.append(fsum(path[z*64:(z+1)*64])*expected(ys,first,k is not None))
            for j in (0,1):
                key=observe(z,k,j)
                row=posterior.setdefault(key,[0.]*64)
                prob=pr if first==j else 1-pr
                for idx,v in enumerate(path[64*z:64*z+64]):row[idx]+=v*prob
        # Expand observable histories, marginalizing unchosen outcomes
        # before selecting any subsequent order.
        ranks={}
        later=[]
        for width in (16,4,1):
            nxt={}
            scores=[]
            for key,w in posterior.items():
                a=order(w,width)
                ranks[key]=a
                for z,bits in enumerate(BITS):
                    scores.append(fsum(w[z*width:(z+1)*width])*expected(bits,a,False))
                if width==1:continue
                for j,y in BITS:
                    s,t=[r*width for r,b in enumerate(BITS) if b[j]==y]
                    prob=H if j==a else 1-H
                    nxt[key+(j,y)]=[(w[s+i]+w[t+i])*prob for i in range(width)]
            later.append(fsum(scores))
            posterior=nxt
        now=fsum(terms)
        success=fsum(x for n,x in enumerate(path) if bit(n//64,first))
        return ranks,dict(immediate=now,pass_=success,later=later,total=now+fsum(later))
    free,base=branch(None)
    base['pass']=base.pop('pass_')
    def inspect(k):
        policy,out=branch(k)
        out['pass']=out.pop('pass_')
        # Propagate probability mass over pairs of histories only until
        # their actions first disagree. Shared draws couple the two worlds.
        joint=Counter()
        for n,p in enumerate(path):
            z,tail=divmod(n,64)
            for u,prob in [(0,L),(L,H-L),(H,1-H)]:
                x=rank if u<H else 1-rank
                y=k if u<(H if bit(z,k) else L) else 1-k
                joint[(observe(z,None,x),observe(z,k,y),tail//4)]+=p*prob
        diff=[]
        for stride in (4,1,0):
            nxt=Counter()
            for (x,y,word),p in joint.items():
                a=free[x]
                if policy[y]!=a:diff.append(p)
                elif stride:
                    z,tail=divmod(word,stride)
                    for j in (0,1):
                        suffix=(j,bit(z,j))
                        nxt[x+suffix,y+suffix,tail]+=p*(H if j==a else 1-H)
            joint=nxt
        direct=out['immediate']-base['immediate']
        future=fsum(out['later'])-fsum(base['later'])
        change=fsum(diff)
        assert 0<=change<=1+1e-12 and abs(future)<=3*change+1e-12
        if locked:assert change==0 and abs(future)<1e-12
        return dict(**out,change=min(change,1.),direct=direct,future=future,net=10.5*(direct+future)-.4)
    options=[inspect(0),inspect(1)]
    eps=1e-10
    if mode in ('fair','uniform','noRead'):parts={'fair':[0,8,8],'uniform':[4,6,6],'noRead':[16,0,0]}[mode]
    elif mode in ('entropy','tree'):
        a,b=[-abs(x['pass']-.5) if mode=='entropy' else x['total'] for x in options]
        parts=[0,8,8] if abs(a-b)<=eps else [0,14,2] if a>b else [0,2,14]
    else:
        gains=[10.5*x['direct']-.4 if locked or mode=='myopic' else x['net'] for x in options]
        eligible=[j for j,x in enumerate(gains) if x>eps]
        if not eligible:parts=[14,1,1]
        else:
            u=[x['change'] if mode=='impact' else gains[j] for j,x in enumerate(options)]
            if mode!='impact':eligible=[0,1]
            best=max(u[j] for j in eligible)
            winners=[j for j in eligible if best-u[j]<=eps]
            parts=[1]+[1+(13//len(winners) if len(winners)==1 else 6.5) if j in winners else 1 for j in range(2)]
    choice=next(j for j in range(3) if draw<sum(parts[:j+1])*GRID/16)
    return dict(version='paired-acquisition.v1',horizon=4,draw=draw,grid=GRID,
        forecast=dict(none=base,options=options),parts=parts,choice=choice,preferred=rank,
        first=choice-1 if choice else rank,read=bool(choice))


def plan(cfg,i,worlds,mass,offers,spent,last,anchor,state):
    mode=cfg['mode']
    a=old.plan('track',cfg,i,worlds,mass,offers,spent,last,anchor,[0]*3)
    a['version']='paired-acquisition.v1/'+mode
    if i<32:return a
    a.pop('comparison')
    ref=first(anchor)
    q=old.predictor(worlds,mass)
    check(q,a['joint'])
    rank=first(q,0 if mode in ('reset','static') else ref)
    receipt=None
    if i%4==0:
        assert spent==0
        receipt=acquisition(mode,state,rank,ref,cfg['coins'][(i-32)//4])
        a['acquisition']=receipt
    paid=bool(receipt and receipt['read'])
    j=receipt['first'] if paid else rank
    a['retention']=dict(version='conditional-transitions.v1',reference=ref,preferred=rank,
        first=j,draw=receipt['draw'] if paid else None,grid=GRID,probabilities=state['probabilities'],
        kernels=state['kernels'],forecasts=[old.predictor(worlds,w) for w in state['states']],joint=q)
    u,v=S[j],S[1-j]
    def success(k,read):return fsum(p*expected(y,k,read) for p,y in zip(q,BITS))
    gross=10.5*(success(j,True)-success(rank,False)) if paid else 0.
    a.update(enable=paid,assumption='fixed revisions, one optional inspection then three unpaid decisions, coupled native draws',wait=0,
        ordered=[u,v],actionLaw=dict(base={u:H,v:1-H},redirect={u:L,v:1-L}),
        gross=gross,net=gross-.4*paid,predictedHits={'none':success(rank,False)},
        candidates=['none'],probabilities={'none':1},selected='inspect:'+u if paid else 'none')
    if receipt:
        a['candidates']+=['inspect:s0','inspect:s1']
        a['probabilities']=dict(zip(a['candidates'],[p/16 for p in receipt['parts']],strict=True))
        for k in range(2):
            a['predictedHits']['inspect:'+S[k]]=success(k,True)
            check(receipt['forecast']['options'][k]['immediate'],success(k,True))
    return a


def config(c,mode,series):
    cfg=dict(tenantId='paired',series=series,firstAt=10000,mode=mode,scopes=S,
        rule='paired-acquisition.v1',coins=c['coins'])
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
    losses=[]
    netLoss=0.
    totals={'train':Counter(),'eval':Counter()}
    path=[]
    events=[]
    meter=dict(user=0,system=0,wall=0.)
    checks=iter(t['checkpoints'])
    for i,w in enumerate(t['windows']):
        a=plan(cfg,i,worlds,mass,offers,spent,last,anchor,state)
        receipt=json.loads(w['receipt'])
        check(receipt,a)
        assert receipt['selected'] in receipt['candidates']
        assert receipt['probabilities']==a['probabilities'] and abs(fsum(a['probabilities'].values())-1)<1e-12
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
            if i%4!=0:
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
            if i<32 or mode in ('tree','fair','entropy'):assert spent==1
            elif mode=='noRead':assert spent==0
            else:assert spent in (0,1)
            spent=0
        if (i+1)%32==0:
            check(next(checks),dict(version='paired-acquisition.v1',cfg=cfg,cursor=i+1,weights=mass,
                anchor=anchor,retention=state,logOdds=0,offers=offers,spent=0,previous=last,pending=None))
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
            assert s['train']['reads']==8 and 0<=s['eval']['reads']<=16
            scores[k]=s
        assert all(scores[k]['path'][:32]==scores['acquire']['path'][:32] for k in arms if k!='static')
        for k in arms:
            v=scores[k]['eval']
            assert v['unpaidGoals']-scores['frozen']['eval']['unpaidGoals']==v['wins']-v['losses'] or k=='static'
        m=meta[c['key']]
        rows.append(dict(key=c['key'],source=m['source'],order=m['order'],repeat=m['repeat'],scores=scores))
    assert files=={p.name for p in (HERE/'traces').iterdir()}
    out=summary(rows,arms)
    for k,v in out.items():print(k,v['hits'],v['unpaidGoals'],v['reads'],v['logicalNet'],v['net'])
    v=out['acquire']
    controls=[k for k in arms if k!='acquire']
    net=all(v[key]>out[k][key]+1e-10 for k in controls for key in ('net','logicalNet'))
    learning=all(v[key]>out[k][key]+1e-10 for k in controls for key in ('unpaidGoals','conditional'))
    def by(field):
        return {str(i):summary([r for r in rows if r[field]==i],arms) for i in sorted({r[field] for r in rows})}
    loo={str(i):summary([r for r in rows if r['source']!=i],arms) for i in data['eligible'] if len(data['eligible'])>1}
    src=by('source')
    def win(r,k):return r['acquire']['unpaidGoals']>r[k]['unpaidGoals']
    robust=all(all(win(r,k) for r in loo.values()) and 2*sum(win(r,k) for r in src.values())>len(src)
               for k in ['frozen','myopic'])
    primary=len(data['eligible'])>=4 and net and learning and robust
    return dict(leaveOneOut=loo,leaveOutWins=robust,protocol=PROTOCOL,inputs=INPUTS,pooled=out,sources=src,repeats=by('repeat'),
        orders=by('order'),primary=primary,net=net,learning=learning,promotion=False,paths=rows)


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
