"""Independent enumerator for randomized verification of disagreements.
Reuse B126's reconstruction of original bytes, actions and operations.
"""
import sys,json,gzip
from pathlib import Path
from math import exp,log,fsum,isfinite
from itertools import product
from collections import Counter
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent/'phase3-batch126'))
import verify as old
from verify import S,H,L,HI,LO,GRID,states,posterior,predictor,observe,native,check,sha,ZERO

PROTOCOL='873647f76b28b98915ae6cf754f7381bf831b0d7f3edf3bf1b0ab47720aeb6e1'


def load():
    raw=(HERE/'protocol.json').read_bytes()
    assert sha(raw)==PROTOCOL
    spec=json.loads(raw)
    data,previous=old.load()
    assert spec['cap']==previous['cap'] and spec['costs']==previous['costs'] and spec['source']==old.INPUTS
    assert set(spec['tapes'])=={c['key'] for c in data['cases']}
    for draws in spec['tapes'].values():
        assert len(draws)==64 and all(len(pair)==2 and all(type(n)==int and 0<=n<GRID for n in pair) for pair in draws)
    return data,spec


def plan(cfg,i,worlds,mass,offers,spent,last,anchor,loss):
    if i<32:
        a=old.plan('blend',cfg,i,worlds,mass,offers,spent,last,anchor,loss)
        a['version']='paired-probe.v1/'+cfg['mode']
        return a
    shadow=predictor(worlds,mass)
    odds=loss[0]-loss[1]
    weight=exp(odds)/(1+exp(odds))
    probs=[p+weight*(q-p) for p,q in zip(anchor,shadow)]
    frozen=int(anchor[1]>anchor[2]+ZERO)
    pref=frozen if abs(probs[1]-probs[2])<=ZERO else int(probs[1]>probs[2])
    comparison=dict(anchor=anchor,shadow=shadow,weight=weight,logOdds=odds,reference=frozen,
        proposal=int(shadow[1]>shadow[2]+ZERO),preferred=pref,joint=probs)
    when,which=cfg['draws'][i-32]
    left=4-i%4
    conflict=pref!=frozen
    if spent:cut=0
    elif cfg['mode']=='uniform':cut=GRID//left
    elif left==1:cut=GRID
    elif conflict:cut=GRID*3//4
    else:cut=GRID//8
    buy=when<cut
    first=which*2//GRID if conflict and buy else pref
    probe=dict(version='probe-draw.v1',when=when,which=which,grid=GRID,cutoff=cut,probability=cut/GRID,
        disagreement=conflict,read=buy,first=first,preferred=pref,reference=frozen)
    def expected(j,read):
        total=0
        for k,p in enumerate(probs):
            labels=[k>>1,k&1]
            rel=L if read and not labels[j] else H
            total+=p*(rel*labels[j]+(1-rel)*labels[j^1])
        return total
    options=[] if spent else [0,1] if conflict else [pref]
    selection=dict(none=1-cut/GRID)
    forecasts=dict(none=expected(pref,False))
    for j in options:
        action='inspect:'+S[j]
        selection[action]=cut/(GRID*len(options))
        forecasts[action]=expected(j,True)
    u,v=S[first],S[first^1]
    gross=10.5*(expected(first,True)-expected(first,False))
    wait=0.
    for _ in range(left-1):
        if offers:wait=fsum(max(g-.4,wait) for g in offers)/len(offers)
    at=10000+3000*i
    return dict(version='paired-probe.v1/'+cfg['mode'],tenantId='paired',series=cfg['series'],
        id=cfg['series']+'-'+str(i),at=at,deadlineAt=at+2000,previous=last,roles=S,ordered=[u,v],
        phase='eval',candidates=list(selection),selected='inspect:'+u if buy else 'none',enable=buy,
        probabilities=selection,probe=probe,comparison=comparison,joint=probs,
        forecasts=dict(s0=probs[2]+probs[3],s1=probs[1]+probs[3]),discordance=probs[1]+probs[2],
        predictedHits=forecasts,actionLaw=dict(base={u:H,v:1-H},redirect={u:L,v:1-L}),
        price=.4,gross=gross,net=gross-.4,wait=wait,offerHistory=list(offers),
        budget=dict(group=i//4,remaining=1-spent,actions=1,modelTokens=0,maxCredits=2.2 if spent else 2.6),
        assumption='stable revisions within task, empirical future offers, exogenous files',returnBoundClaimed=False)


def symbol(pref,inspect,y,pair):
    first=(2*y[inspect]-1)*(1 if inspect==pref else -1)
    both=((GRID*2-HI-LO)/(2*GRID))
    corrected=(y[pref]-y[1-pref])*(1+both)/(2*both) if pair else first/2
    return dict(centered=first,contrast=float(corrected),pair=pair,
        expectedHits=float(corrected*(2*H-1)),logicalDelta=float(corrected*(2*H-1)*10.5))


def moments(pref,y):
    results=[]
    truth=y[pref]-y[1-pref]
    for j in (0,1):
        for pair in (False,True):
            chance=H if y[j] else L
            result=symbol(pref,j,y,pair)
            results.append(((1-chance if pair else chance)/2,result))
    def variance(name):
        assert abs(fsum(weight*a[name] for weight,a in results)-truth)<1e-13
        return fsum(weight*(a[name]-truth)**2 for weight,a in results)
    return dict(truth=truth,firstVariance=variance('centered'),variance=variance('contrast'))


def score(mode,c,cfg,t,ids):
    assert t['protocol']==PROTOCOL and t['inputs']==old.INPUTS and t['key']==c['key']
    assert len(t['windows'])==96 and t['node'].startswith(('v22.','v24.'))
    assert cfg['series'] not in ids
    ids.add(cfg['series'])
    check(t['cfg'],cfg)
    worlds=states(False)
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
        if extra and (mode!='masked' or i<32):
            labels[first]=y[S[first]]
            sources.append(q['id'])
        feedback=dict(decisionId=last,priorId=r['priorDecision']['id'],queryId=q['id'],
            operationId=r['operationId'],attempts=paid,observedAt=a['at']+1000,sources=sources,labels=labels)
        if i>=32:
            p=receipt['comparison']
            pref=p['preferred']
            conflict=pref!=p['reference']
            totals['eval'].update(dict(disagree=int(conflict),available=int(conflict and a['probe']['cutoff']>0),
                paidDisagreement=int(conflict and paid),both=int(conflict and extra)))
            if paid and conflict and mode!='masked':
                estimate=symbol(pref,first,truth,extra)
                feedback['probeEvidence']=estimate
                events.append(dict(i=i,**moments(pref,truth),**estimate))
            f,s=[observe(p[key],labels) for key in ('anchor','shadow')]
            loss[0]-=log(f)
            loss[1]-=log(s)
            loss[2]-=log(observe(receipt['joint'],labels))
            check(loss[2],-log(.5*(exp(-loss[0])+exp(-loss[1]))))
        check(w['result'],feedback)
        mass=posterior(worlds,mass,labels)
        offers=(offers+[a['gross']])[-16:]
        if i==31:anchor=predictor(worlds,mass)
        if i%4==3:
            assert spent==1
            spent=0
        if (i+1)%32==0:
            check(next(checks),dict(version='paired-probe.v1',cfg=cfg,cursor=i+1,weights=mass,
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
        events=[]
        for row in rows:
            totals.update(row['scores'][k]['eval'])
            events.extend(row['scores'][k]['events'])
        for name in ('logLoss','discordanceBrier','brier','brier0','brier1'):
            totals[name]/=totals['actions']
        out[k]=dict(totals)
        if k!='masked':
            out[k]['audit']={name:fsum(d[name] for d in events) for name in
                ('truth','centered','contrast','firstVariance','variance','expectedHits','logicalDelta')}
    return out


def config(c,mode,series,spec):
    return dict(tenantId='paired',series=series,firstAt=10000,mode=mode,scopes=S,
        rule='paired-probe.v1',draws=spec['tapes'][c['key']])


def grade():
    data,spec=load()
    arms=spec['arms']
    table=[dict(preferred=p,labels=y,**moments(p,y)) for p in [0,1] for y in (list(q) for q in product([0,1],repeat=2))]
    rows=[]
    ids=set()
    files=set()
    for i,c in enumerate(data['cases']):
        scores={}
        for k in arms:
            file=HERE/'traces'/(c['key']+'-'+k+'.json.gz')
            files.add(file.name)
            with gzip.open(file) as f:t=json.load(f)
            cfg=config(c,k,t['cfg']['series'],spec)
            s=score(k,c,cfg,t,ids)
            for name,cap in spec['cap'].items():
                assert s['eval'][name]+s['train'][name]<=cap
            assert s['train']['reads']==8 and s['eval']['reads']==16
            scores[k]=s
        assert all(scores[k]['path'][:32]==scores['target']['path'][:32] for k in arms)
        rows.append(dict(key=c['key'],source=data['eligible'][i//6],order=i%2,scores=scores))
    assert files=={p.name for p in (HERE/'traces').iterdir()}
    out=summary(rows,arms)
    for k,v in out.items():print(k,v)
    variance=max(v['variance'] for v in table)<max(v['firstVariance'] for v in table)
    count=out['target']['paidDisagreement']>out['uniform']['paidDisagreement']
    returns=all(out['target'][key]>out[k][key] for k in ('uniform','masked') for key in ('hits','net','logicalNet'))
    return dict(protocol=PROTOCOL,scope='mechanism-only',pooled=out,
        sources={str(i):summary([r for r in rows if r['source']==i],arms) for i in data['eligible']},
        orders=[summary(rows[i::2],arms) for i in range(2)],varianceTable=table,
        moreEvidence=count,smallerWorstVariance=variance,betterReturn=returns,
        passes=count and variance and returns,promotion=False,paths=rows)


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
