"""Offline evaluation on archived, pre-action receipts. Reuse the native
file verifier, reconstruct conditional tests by enumerating observation symbols.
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
INPUTS='355a85e5eb56edc68b5ed80c84208715b5ba1d2c5b9f72c96b4e8ced17ee3fc1'


def load():
    raw=(HERE/'inputs.json').read_bytes()
    assert sha(raw)==INPUTS and json.loads(raw)==inputs.materialize()
    return json.loads(raw),inputs.spec()


def first(p,tie=0):
    return tie if abs(p[1]-p[2])<=1e-12 else int(p[1]>p[2])


ACTIVE={'gate','masked','shuffle','noRead'}


def boundary(q,ref,paid,role):
    # Fit a tied-marginal null to the distribution of observable symbols.
    a,b=old.observe(q,(True,None)),old.observe(q,(None,True))
    if (b-a)*(1-2*ref)<=0:return q
    if paid:
        v=[q[0],(q[1]+q[2])/2,(q[1]+q[2])/2,q[3]]
    else:
        m=H*(b if role else a)+(1-H)*(a if role else b)
        v=[(1-m)**2,m-m*m,m-m*m,m*m]
    return v


def plan(cfg,i,worlds,mass,offers,spent,last,anchor,loss,logs):
    mode=cfg['mode']
    base={'frozen':'anchor','reset':'reset','noRead':'noProbe'}.get(mode,'blend')
    a=old.plan(base,cfg,i,worlds,mass,offers,spent,last,anchor,loss)
    a['version']='paired-evidence.v1/'+mode
    if i<32:return a
    p=a['comparison']
    ref=p['reference']
    q=p['joint']
    p['preferred']=first(q,ref) if mode!='reset' else 0
    sh=p['shadow']
    prop=sh[1+ref]-sh[2-ref]>1e-12
    capital=fsum(exp(x) for x in logs)/3 if logs else None
    auth=bool(capital and capital>=10 and prop)
    if mode in ACTIVE:rank=ref^int(auth)
    elif mode=='track':rank=p['proposal']
    else:rank=p['preferred']
    paid=a['enable']
    coin=cfg['coins'][(i-32)//4] if paid else None
    j=int(coin>=GRID//2) if paid else rank
    options=[sh]
    for d in (3,1):
        cells=[d*(10-d),(10-d)**2,d*d,d*(10-d)]
        options.append([n/100 for n in (cells[::-1] if ref else cells)])
    a['challenge']=dict(version='paired-conditional.v1',threshold=10,logs=logs,capital=capital,
        proposing=prop,authorized=auth,preferred=rank,draw=coin,grid=GRID,first=j,
        channel='action' if not paid else 'inspection' if mode=='masked' else 'partial-pair',
        tests=[dict(alternative=w,boundary=boundary(w,ref,paid,rank)) for w in options])
    u,v=S[j],S[1-j]
    def success(role,inspect):
        total=0
        for cell,z in enumerate(q):
            bits=(cell>>1,cell&1)
            same=H if not inspect or bits[role] else L
            total+=z*(same*bits[role]+(1-same)*bits[role^1])
        return total
    gross=10.5*(success(j,True)-success(j,False))
    a.update(ordered=[u,v],actionLaw=dict(base={u:H,v:1-H},redirect={u:L,v:1-L}),
        gross=gross,net=gross-.4,predictedHits={'none':success(rank,False)})
    if paid:
        a.update(candidates=['none','inspect:s0','inspect:s1'],selected='inspect:'+u,
            probabilities={'none':0,'inspect:s0':.5,'inspect:s1':.5})
        for k in range(2):a['predictedHits']['inspect:'+S[k]]=success(k,True)
    elif not spent:
        a.update(candidates=['none','inspect:'+u],probabilities={'none':1,'inspect:'+u:0})
        a['predictedHits']['inspect:'+u]=success(j,True)
    return a


def factor(test,labels):
    return old.observe(test['alternative'],labels)/old.observe(test['boundary'],labels)


def validate_factors(ch,ref):
    # Independent oracle: sum over every possible inspection/action and
    # verify all four vertices of the conditional null, including ties.
    paid=ch['draw'] is not None
    for t in ch['tests']:
        mean=[]
        for y in product((False,True),repeat=2):
            m=0
            for j in ([0,1] if paid else [ch['first']]):
                same=H if not paid or y[j] else L
                for picked in (j,1-j):
                    symbols=[None,None]
                    if paid:symbols[j]=y[j]
                    if ch['channel']!='inspection':symbols[picked]=y[picked]
                    m+=(.5 if paid else 1)*(same if picked==j else 1-same)*factor(t,symbols)
            mean.append(m)
        for x in (mean[0],mean[3],(mean[1]+mean[2])/2):check(x,1.)
        assert mean[2-ref]<=1+1e-12


def config(c,mode,series):
    cfg=dict(tenantId='paired',series=series,firstAt=10000,mode=mode,scopes=S,
        rule='paired-evidence.v1',coins=c['coins'])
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
    logs=[0.,0.,0.] if mode in ACTIVE else None
    meter=dict(user=0,system=0,wall=0.)
    checks=iter(t['checkpoints'])
    for i,w in enumerate(t['windows']):
        a=plan(cfg,i,worlds,mass,offers,spent,last,anchor,loss,logs)
        receipt=json.loads(w['receipt'])
        if i>=32:
            # Capital may be exponential, compare positive values on their log scale.
            x=receipt['challenge']['capital']
            y=a['challenge']['capital']
            if y is not None:
                assert type(x) in (int,float) and x>0
                check(log(x),log(y))
                receipt['challenge']['capital']=y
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
            labels=[not b if b is not None else None for b in labels]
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
            ch=a['challenge']
            ref=p['reference']
            if logs:
                validate_factors(ch,ref)
                factors=[factor(t,labels) for t in ch['tests']]
                logs=[x+log(y) for x,y in zip(logs,factors)]
                feedback['test']=dict(logs=logs,factors=factors)
                events.append([i,ch['capital'],ch['proposing'],ch['authorized']])
                metrics.update(dict(crossed=int(ch['capital']>=10),authorized=int(ch['authorized'])))
            if i%4!=0:
                frozen=ref^int(c['draws'][i][1]>=old.HI)
                regret=hit-truth[frozen]
                metrics.update(dict(unpaidGoals=hit,conditional=H*truth[first]+(1-H)*truth[1-first],
                    changes=int(first!=ref),wins=int(regret>0),losses=int(regret<0),ties=int(first!=ref and not regret)))
            elif paid:
                metrics.update(dict(probeHits=hit,extra=int(extra)))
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
            check(next(checks),dict(version='paired-evidence.v1',cfg=cfg,cursor=i+1,weights=mass,
                anchor=anchor,evidenceLogs=logs,logOdds=loss[0]-loss[1],offers=offers,spent=0,previous=last,pending=None))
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
        for name in ('wins','losses','ties','changes','unpaidGoals'):totals[name]+=0
        for name in ('logLoss','discordanceBrier','brier','brier0','brier1'):
            totals[name]/=totals['actions']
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
            assert s['train']['reads']==8 and s['eval']['reads']==(0 if k=='noRead' else 16)
            scores[k]=s
        assert all(scores[k]['path'][:32]==scores['gate']['path'][:32] for k in arms if k!='static')
        for k in arms:
            v=scores[k]['eval']
            assert v['unpaidGoals']-scores['frozen']['eval']['unpaidGoals']==v['wins']-v['losses'] or k=='static'
            if k not in ('noRead','static'):
                assert scores[k]['path'][32::4]==scores['frozen']['path'][32::4]
        m=meta[c['key']]
        rows.append(dict(key=c['key'],source=m['source'],order=m['order'],repeat=m['repeat'],scores=scores))
    assert files=={p.name for p in (HERE/'traces').iterdir()}
    out=summary(rows,arms)
    for k,v in out.items():print(k,v)
    primary=len(data['eligible'])>=3 and all(out['gate'][key]>out[k][key]+1e-10 for k in arms if k!='gate'
        for key in ('unpaidGoals','net','logicalNet'))
    conditional=all(out['gate']['conditional']>out[k]['conditional']+1e-10 for k in ('track','blend','masked','frozen'))
    def by(field):
        return {str(i):summary([r for r in rows if r[field]==i],arms) for i in sorted({r[field] for r in rows})}
    return dict(protocol=PROTOCOL,inputs=INPUTS,pooled=out,sources=by('source'),repeats=by('repeat'),
        orders=by('order'),primary=primary,conditional=conditional,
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
