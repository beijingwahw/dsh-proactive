"""Offline evaluation on archived, pre-action receipts. Reuse the native
file verifier, reconstruct two-step plans by enumerating observation symbols.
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
INPUTS='3b50dfea9ed439057875d2ef580309d5c658fb72c1fa5746030eb29a86674ba5'


def load():
    raw=(HERE/'inputs.json').read_bytes()
    assert sha(raw)==INPUTS and json.loads(raw)==inputs.materialize()
    return json.loads(raw),inputs.spec()


def first(p,tie=0):
    return tie if abs(p[1]-p[2])<=1e-12 else int(p[1]>p[2])


def mix(f,s,lf,ls):
    a,b=exp(-lf),exp(-ls)
    return [(x*a+y*b)/(a+b) for x,y in zip(f,s)]


def next_value(p):
    x,y=p[2]+p[3],p[1]+p[3]
    return max(H*x+(1-H)*y,H*y+(1-H)*x)


def alternatives(mode,comparison,worlds,mass,loss):
    # Partition the four cells by visible information, so a one-label
    # outcome never conditions on the other file.
    frozen=mode in ('frozen','reset','static')
    f=comparison['anchor']
    s=comparison['shadow']
    joint=comparison['joint']
    cache={}
    def expected(labels):
        if frozen:return next_value(joint)
        if labels not in cache:
            a,b=old.observe(f,labels),old.observe(s,labels)
            next_shadow=old.predictor(worlds,old.posterior(worlds,mass,labels))
            cache[labels]=next_value(mix(f,next_shadow,loss[0]-log(a),loss[1]-log(b)))
        return cache[labels]
    out=[]
    for j in (0,1):
        now=future=paired=0.
        for y in (False,True):
            prob=H if y else L
            labels=(y,None) if j==0 else (None,y)
            w=old.observe(joint,labels)*prob
            now+=w*y
            future+=w*expected(labels)
            for z in (False,True):
                both=(y,z) if j==0 else (z,y)
                w=old.observe(joint,both)*(1-prob)
                paired+=w
                now+=w*z
                future+=w*expected(both)
        out.append(dict(now=now,next=future,paired=paired,net=10.5*(now+future)-4.8))
    return out


def plan(cfg,i,worlds,mass,offers,spent,last,anchor,loss):
    mode=cfg['mode']
    # Use the original B126 training and no-reading path, parameterized
    # here for the three controls with a fixed forecast.
    base={'frozen':'anchor','reset':'reset','noRead':'noProbe'}.get(mode,'blend')
    a=old.plan(base,cfg,i,worlds,mass,offers,spent,last,anchor,loss)
    a['version']='paired-value.v1/'+mode
    if i<32:return a
    p=a['comparison']
    if mode=='static':
        assert first(p['joint'])==0
    if not a['enable']:return a
    ref=first(p['joint'],p['reference']) if mode!='reset' else 0
    p['preferred']=ref
    options=alternatives(mode,p,worlds,mass,loss)
    diff=options[0]['net']-options[1]['net']
    shift=0 if mode in ('fair','static','reset','frozen') or abs(diff)<=1e-10 else (1 if diff>0 else -1)
    threshold=GRID//2+(-shift if mode=='reverse' else shift)*(GRID//8)
    coin=cfg['coins'][(i-32)//4]
    j=int(coin>=threshold)
    u,v=S[j],S[j^1]
    value=dict(version='two-window.v1',draw=coin,grid=GRID,threshold=threshold,first=j,preferred=ref,options=options,
        preferredProbability=(threshold if ref==0 else GRID-threshold)/GRID)
    q=p['joint']
    direct=H*q[2-j]+(1-H)*q[1+j]+q[3]
    gross=10.5*(options[j]['now']-direct)
    a.update(value=value,ordered=[u,v],candidates=['none','inspect:s0','inspect:s1'],selected='inspect:'+u,
        probabilities={'none':0,'inspect:s0':threshold/GRID,'inspect:s1':1-threshold/GRID},
        predictedHits={'none':next_value(q),'inspect:s0':options[0]['now'],'inspect:s1':options[1]['now']},
        actionLaw=dict(base={u:H,v:1-H},redirect={u:L,v:1-L}),gross=gross,net=gross-.4)
    return a


def evidence(x,y,p):
    # Outcomes in the order preferred, other. The two singletons plus
    # the probability of the paired observation form a partition of unity.
    left=p*(H if x else L)
    right=(1-p)*(H if y else L)
    scale=1. if p==.5 else 4/3
    a=scale*(1-p) if x else -1.
    b=-scale*p if y else 1.
    both=1-left-right
    z=(x-y-left*a-right*b)/both
    mean=fsum([left*a,right*b,both*z])
    assert abs(mean-(x-y))<1e-12 and both>0
    var=fsum([left*(a-mean)**2,right*(b-mean)**2,both*(z-mean)**2])
    assert var<.41
    return (a,b,z),var


def config(c,mode,series):
    cfg=dict(tenantId='paired',series=series,firstAt=10000,mode=mode,scopes=S,
        rule='paired-value.v1',coins=c['coins'])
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
    loss=[0.,0.,0.]
    totals={'train':Counter(),'eval':Counter()}
    path=[]
    events=[]
    meter=dict(user=0,system=0,wall=0.)
    checks=iter(t['checkpoints'])
    for i,w in enumerate(t['windows']):
        a=plan(cfg,i,worlds,mass,offers,spent,last,anchor,loss)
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
        if extra and (mode!='masked' or i<32):
            labels[first]=y[S[first]]
            sources.append(q['id'])
        if not learning:
            labels=[None,None]
            sources=[]
        if mode=='shuffle' and i>=32 and c['swaps'][i]:labels.reverse()
        feedback=dict(decisionId=last,priorId=r['priorDecision']['id'],queryId=q['id'],
            operationId=r['operationId'],attempts=paid,observedAt=a['at']+1000,sources=sources,labels=labels)
        if i>=32:
            p=receipt['comparison']
            if learning:
                f,s=[old.observe(p[key],labels) for key in ('anchor','shadow')]
                loss[0]-=log(f)
                loss[1]-=log(s)
                loss[2]-=log(old.observe(receipt['joint'],labels))
                check(loss[2],-log(.5*(exp(-loss[0])+exp(-loss[1]))))
            metrics=totals['eval']
            if i%4!=0:
                metrics.update(dict(unpaidGoals=hit,conditional=H*truth[first]+(1-H)*truth[1-first]))
                if i%4==1:metrics.update(dict(nextHits=hit))
            elif paid:
                choice=receipt['value']
                ref=choice['preferred']
                z=choice['options'][first]
                other=choice['options'][first^1]
                metrics.update(dict(probeHits=hit,nextForecast=z['next'],pairForecast=z['paired'],
                    preferredReads=int(ref==first),tilted=int(choice['threshold']!=GRID//2),
                    betterBranch=int(z['net']>other['net']+1e-10),
                    assignedGain=z['net']-(z['net']+other['net'])/2))
                if mode in ('value','fair','reverse'):
                    x,y2=truth[ref],truth[ref^1]
                    symbols,var=evidence(x,y2,choice['preferredProbability'])
                    val=symbols[2 if extra else int(ref!=first)]
                    feedback['valueEvidence']=dict(contrast=val,expectedHits=val*(2*H-1),
                        logicalDelta=val*(2*H-1)*10.5,pair=extra)
                    events.append(dict(i=i,truth=x-y2,estimated=val,variance=var))
                    metrics.update(dict(truth=x-y2,contrast=val,variance=var))
        check(w['result'],feedback)
        if learning:
            mass=old.posterior(worlds,mass,labels)
            offers=(offers+[a['gross']])[-16:]
        if i==31:anchor=old.predictor(worlds,mass)
        if i>=31 and mode=='reset':mass,offers=[1/len(worlds)]*len(worlds),[]
        if i%4==3:
            assert spent==int(i<32 or mode!='noRead')
            spent=0
        if (i+1)%32==0:
            check(next(checks),dict(version='paired-value.v1',cfg=cfg,cursor=i+1,weights=mass,
                anchor=anchor,logOdds=loss[0]-loss[1],offers=offers,spent=0,previous=last,pending=None))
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
    return dict(**totals,path=path,events=events)


def summary(rows,arms):
    out={}
    for k in arms:
        totals=Counter()
        for row in rows:totals.update(row['scores'][k]['eval'])
        for name in ('logLoss','discordanceBrier','brier','brier0','brier1'):
            totals[name]/=totals['actions']
        totals['unpaidWindows']=48*len(rows)
        out[k]=dict(totals)
    return out


def grade():
    data,spec=load()
    arms=spec['arms']
    table=[dict(truth=[x,y],p=p,variance=evidence(x,y,p)[1]) for x,y,p in product([0,1],[0,1],[.375,.5,.625])]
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
        assert all(scores[k]['path'][:32]==scores['value']['path'][:32] for k in arms if k!='static')
        m=meta[c['key']]
        rows.append(dict(key=c['key'],source=m['source'],order=m['order'],repeat=m['repeat'],scores=scores))
    assert files=={p.name for p in (HERE/'traces').iterdir()}
    out=summary(rows,arms)
    for k,v in out.items():print(k,v)
    primary=len(data['eligible'])>=3 and all(out['value'][key]>out[k][key]+1e-10 for k in arms if k!='value'
        for key in ('unpaidGoals','net','logicalNet'))
    conditional=all(out['value']['conditional']>out[k]['conditional']+1e-10 for k in ('fair','masked','frozen'))
    def by(field):
        return {str(i):summary([r for r in rows if r[field]==i],arms) for i in sorted({r[field] for r in rows})}
    return dict(protocol=PROTOCOL,inputs=INPUTS,pooled=out,sources=by('source'),repeats=by('repeat'),
        orders=by('order'),varianceTable=table,primary=primary,conditional=conditional,
        passes=primary and conditional,promotion=False,paths=rows)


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
