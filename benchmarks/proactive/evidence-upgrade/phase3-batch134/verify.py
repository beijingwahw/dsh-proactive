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
INPUTS='b1e44df4ad2fd7766bb8d88496fdd1828acb80ca30eb38e5b1225988a853ccc2'


def load():
    raw=(HERE/'inputs.json').read_bytes()
    assert sha(raw)==INPUTS and json.loads(raw)==inputs.materialize()
    return json.loads(raw),inputs.spec()


def first(p,tie=0):
    return tie if abs(p[1]-p[2])<=1e-12 else int(p[1]>p[2])


KERNELS=['stay','standard','fast','level','left','right','swap']
ACTIVE={'compact','full','aware','naive','select','first','next','entropy','decode','shuffle','noRead'}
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


def step(worlds,state,labels,redirect=None):
    obs=[likelihood(q,labels,redirect) for q in worlds]
    vals=[]
    states=[]
    for key,w in zip(state['kernels'],state['states'],strict=True):
        raw=[a*b for a,b in zip(w,obs,strict=True)]
        z=fsum(raw)
        vals.append(z)
        if key=='standard' and redirect is None:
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


MARGINAL={'aware','select','first','next','entropy'}
LIMITED={'compact','select','first','next','entropy'}
def likelihood(q,labels,redirect):
    total=0.
    for idx,bits in enumerate(product([False,True],repeat=2)):
        if all(y is None or y==bit for y,bit in zip(labels,bits)):
            total+=q[idx]*(1 if redirect is None else (1-H if bits[redirect] else 1-L))
    return total

# Independent backward dynamic program. No kernel-specific analytic
# identities. For each grid point propagate right-minus-left utility.
def curves():
    q=old.states(False)
    out={}
    for k in KERNELS:
        values=[p[1]-p[2] for p in q]
        rows=[]
        for _ in range(15):
            values=[fsum(values[j]*p for j,p in row) for row in MATRICES[k]]
            rows.append(values)
        out[k]=rows
    return out
UTIL=curves()

def memory(mode,p,writes,left,state,worlds):
    j=p['first']
    b=4-writes if mode in LIMITED else None
    n=min(15,left)
    branches=[]
    if p['draw'] is not None and mode in MARGINAL:
        for bit in (0,1):
            ids=[i for i,z in enumerate(product((0,1),repeat=2)) if z[1-j]==bit]
            weights=[1-L,1-H]
            m=[p['joint'][k]*r for k,r in zip(ids,weights)]
            z=fsum(m)
            entropy=-fsum(x/z*log(x/z) for x in m)
            u=[]
            for cell,r in zip(ids,weights):
                term=[]
                for kind,p0,mass in zip(state['kernels'],state['probabilities'],state['states']):
                    w=[p0*r*w0*q[cell] for w0,q in zip(mass,worlds)]
                    term.append([fsum(a*x for a,x in zip(w,row)) if (i+1)%4 else 0.
                                for i,row in enumerate(UTIL[kind][:n])])
                u.append([fsum(v) for v in zip(*term)])
            lift=[(2*H-1)*(abs(x)+abs(y)-abs(x+y))/(2*z) for x,y in zip(*u)]
            value=fsum(lift)
            admit=bool(b and (mode=='first' or mode=='entropy' and entropy>=.5 or
                 mode=='next' and lift[0]>1e-12 or mode=='select' and value>1e-12))
            branches.append(dict(mass=z,entropy=entropy,value=value,lift=lift,admit=admit,**{'pass':m[1]/z}))
    return dict(version='inspection-memory.v1',mode=mode,preferred=p['preferred'],first=j,draw=p['draw'],
        remaining=b,horizon=n,branches=branches)


def write(mode,draw,order,picked,hit,plan):
    inferred=None
    if picked==order:kind='same'
    elif mode in ('decode','compact'):
        support=[v for v in (False,True) if draw>=GRID*(H if v else L)]
        assert support
        if len(support)==1:kind,inferred='decoded',support[0]
        else:kind='write' if mode=='compact' and plan['remaining'] else 'omit'
    elif mode in MARGINAL:
        kind='write' if plan['branches'][int(hit)]['admit'] else 'marginal'
    else:kind='omit' if mode=='naive' else 'write'
    return dict(kind=kind,inferred=inferred)

def plan(cfg,i,worlds,mass,offers,spent,last,anchor,state,writes):
    mode=cfg['mode']
    a=old.plan('track',cfg,i,worlds,mass,offers,spent,last,anchor,[0]*3)
    a['version']='paired-memory.v1/'+mode
    if i<32:return a
    a.pop('comparison')
    ref=first(anchor)
    q=old.predictor(worlds,mass)
    check(q,a['joint'])
    rank=first(q,0 if mode in ('track','reset','static') else ref)
    if mode=='noRead':a.update(enable=False,selected='none')
    paid=a['enable']
    coin=cfg['coins'][(i-32)//4] if paid else None
    j=int(coin>=GRID//2) if paid else rank
    a['retention']=dict(version='conditional-transitions.v1',reference=ref,preferred=rank,
        first=j,draw=coin,grid=GRID,probabilities=state['probabilities'],kernels=state['kernels'],
        forecasts=[old.predictor(worlds,w) for w in state['states']],joint=q)
    a['memory']=memory(mode,a['retention'],writes,95-i,state,worlds)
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
        rule='paired-memory.v1',coins=c['coins'])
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
    writes=0
    losses=[]
    netLoss=0.
    totals={'train':Counter(),'eval':Counter()}
    path=[]
    events=[]
    meter=dict(user=0,system=0,wall=0.)
    checks=iter(t['checkpoints'])
    for i,w in enumerate(t['windows']):
        a=plan(cfg,i,worlds,mass,offers,spent,last,anchor,state,writes)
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
        certificate=redirect=None
        if i>=32 and paid and learning:
            certificate=write(mode,c['draws'][i][1],first,picked,hit,receipt['memory'])
            kind=certificate['kind']
            if kind=='decoded':
                labels[first]=certificate['inferred']
                assert labels[first]==y[S[first]]
            if kind=='marginal':redirect=first
            if kind=='write':
                writes+=1
                assert extra
            totals['eval']['event_'+kind]+=1
        if extra and (i<32 or (certificate and kind=='write')):
            labels[first]=y[S[first]]
            sources.append(q['id'])
        if mode in LIMITED:assert writes<=4
        if not learning:
            labels=[None,None]
            sources=[]
        if mode=='shuffle' and i>=32 and c['swaps'][i]:
            labels.reverse()
        feedback=dict(decisionId=last,priorId=r['priorDecision']['id'],queryId=q['id'],
            operationId=r['operationId'],attempts=paid,observedAt=a['at']+1000,sources=sources,labels=labels)
        if certificate:feedback['write']=certificate
        if i>=32:
            p=a['retention']
            ref=p['reference']
            metrics=totals['eval']
            observed=[None,None]
            for k in {picked,first} if paid else {picked}:observed[k]=bool(truth[k])
            metrics.update(dict(visibleLog=-log(old.observe(receipt['joint'],observed))))
            metrics['gapMse']+=(receipt['joint'][1]-receipt['joint'][2]-truth[1]+truth[0])**2
            if learning:
                retained,mass=step(worlds,state,labels,redirect)
                feedback['retained']=retained
                for k,v in enumerate(retained['likelihoods']):
                    check(v,likelihood(p['forecasts'][k],labels,redirect))
                    losses[k]-=log(v)
                check(retained['predictive'],likelihood(p['joint'],labels,redirect))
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
            assert spent==int(i<32 or mode!='noRead')
            spent=0
        if (i+1)%32==0:
            check(next(checks),dict(version='paired-memory.v1',cfg=cfg,cursor=i+1,weights=mass,
                anchor=anchor,writes=writes,retention=state,logOdds=0,offers=offers,spent=0,previous=last,pending=None))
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
    return dict(**totals,writes=writes,path=path,events=events,kernels=state['kernels'],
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
        totals['gapMse']/=totals['actions']
        totals['event_write']+=0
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
        assert all(scores[k]['path'][:32]==scores['full']['path'][:32] for k in arms if k!='static')
        for k in arms:
            v=scores[k]['eval']
            assert v['unpaidGoals']-scores['frozen']['eval']['unpaidGoals']==v['wins']-v['losses'] or k=='static'
            if k!='noRead':
                assert scores[k]['path'][32::4]==scores['frozen']['path'][32::4]
        with gzip.open(HERE/'traces'/(c['key']+'-compact.json.gz')) as f:short=json.load(f)
        with gzip.open(HERE/'traces'/(c['key']+'-full.json.gz')) as f:complete=json.load(f)
        def compare():
            if scores['compact']['path']!=scores['full']['path']:return False
            for a,b in zip(short['checkpoints'],complete['checkpoints'],strict=True):
                if a['retention']!=b['retention'] or a['weights']!=b['weights']:return False
            for a,b in zip(short['windows'],complete['windows'],strict=True):
                if a['result'].get('retained')!=b['result'].get('retained'):return False
                u,v=json.loads(a['receipt']),json.loads(b['receipt'])
                if any(u.get(k)!=v.get(k) for k in ['retention','joint','forecasts','predictedHits']):return False
            return True
        m=meta[c['key']]
        rows.append(dict(key=c['key'],source=m['source'],order=m['order'],repeat=m['repeat'],same=compare(),scores=scores))
    assert files=={p.name for p in (HERE/'traces').iterdir()}
    out=summary(rows,arms)
    for k,v in out.items():print(k,v)
    def above(a,others,fields,table=out):
        return all(table[a][f]>table[b][f]+1e-10 for b in others for f in fields)
    def by(field):
        return {str(i):summary([r for r in rows if r[field]==i],arms) for i in sorted({r[field] for r in rows})}
    loo={str(i):summary([r for r in rows if r['source']!=i],arms) for i in data['eligible']}
    metrics=['unpaidGoals','conditional','net','logicalNet']
    enough=len(loo)>=4
    compression=enough and all(r['same'] for r in rows) and out['compact']['event_write']<out['full']['event_write']
    utility=enough and above('full',['aware','naive'],metrics) and above('full',['frozen','reset','shuffle','static'],['unpaidGoals']) and above('full',['noRead'],['net','logicalNet']) and all(above('full',['aware'],['unpaidGoals'],v) for v in loo.values())
    selection=enough and above('select',['first','next','entropy','aware'],metrics)
    return dict(leaveOneOut=loo,protocol=PROTOCOL,inputs=INPUTS,pooled=out,sources=by('source'),repeats=by('repeat'),
        orders=by('order'),memoryNative=utility,selectionNative=selection,compression=compression,promotion=False,paths=rows)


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
