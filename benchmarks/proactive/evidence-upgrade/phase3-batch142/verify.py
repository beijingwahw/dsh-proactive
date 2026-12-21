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
fit=module('fit_b142',HERE/'fit.py')
four=fit.v
old=four.old
H,L,GRID=four.H,four.L,four.GRID
S,check,native,sha=old.S,old.check,old.native,old.sha
first,init,expected,step,BITS=four.first,four.init,four.expected,four.step,four.BITS
FITTED={'horizon','short','masked','shuffle','risk','calibrated-risk'}
ACTIVE=FITTED | {'impact','acquire','myopic','tree','fair','noRead'}
PROTOCOL=inputs.PROTOCOL
freeze=(HERE/'freeze.json').read_bytes()
assert sha(freeze)=='8394dcee04fce60aea502b024e6f9ff783bf15bf5e5c16fbf1c1342864875cbb'
for name,h in json.loads(freeze).items():
    raw=(HERE.parents[3]/name).read_bytes()
    assert sha(raw)==h or sha(raw.replace(b'\r\n',b'\n'))==h
COEF=json.loads((HERE/'fit.json').read_bytes())['coef']


def acquisition(mode,state,rank,ref,draw,t):
    a=four.acquisition('impact' if mode in FITTED else mode,state,rank,ref,draw)
    a['version']='paired-horizon.v1'
    options=a['forecast']['options']
    eligible=max(o['net'] for o in options)>.5
    parts=a['parts']
    if mode=='risk':
        a['gate']='risk-margin'
        if not eligible:parts=[14,1,1]
    elif mode=='calibrated-risk' and t%16:
        a['gate']='calibrated-risk'
    elif mode in FITTED and t%16==0:
        x=fit.features(options)
        near,tail=(fsum(p*w for p,w in zip(x,row,strict=True)) for row in COEF)
        a['contrast']=dict(version='unpaid-contrast.v1',continuation='impact',horizon=16,
            features=x,near=near,tail=tail,total=near+tail)
        if mode=='calibrated-risk':
            # Reconstruct the historical B144 heuristic exactly. Its in-sample
            # radius is NOT a valid credit bound for the purchase decision.
            radius=1.672879661237825
            lower=near+tail-radius
            flag=eligible and lower>.5
            a['contrast'].update(calibration='conformal-sum-q95.v1',radius=radius,
                lower=lower,threshold=.5,certified=flag)
            a['gate']='calibrated-positive' if flag else 'uncertainty-explore' if eligible else 'below-margin-explore'
            parts=[1,14,1] if flag else [14,1,1]
        elif min(o['net'] for o in options)>1e-10:
            d=near if mode=='short' else near+tail
            parts=[1,7.5,7.5] if abs(d)<=1e-10 else [1,1,14] if d<0 else [1,14,1]
    j=sum(draw>=GRID*sum(parts[:k])/16 for k in (1,2))
    a.update(choice=j,parts=parts,read=bool(j),first=j-1 if j else rank)
    return a


INPUTS='e60982b90fbd6a00b50f58e005b54142b4392c19508a2029a5463d57e55b4dce'


def load():
    raw=(HERE/'inputs.json').read_bytes()
    assert sha(raw)==INPUTS and json.loads(raw)==inputs.materialize()
    return json.loads(raw),inputs.spec()


def plan(cfg,i,worlds,mass,offers,spent,last,anchor,state,policy=acquisition):
    mode=cfg['mode']
    a=old.plan('track',cfg,i,worlds,mass,offers,spent,last,anchor,[0]*3)
    a['version']=cfg['rule']+'/'+mode
    if i<32:return a
    a.pop('comparison')
    ref=first(anchor)
    q=old.predictor(worlds,mass)
    check(q,a['joint'])
    rank=first(q,0 if mode in ('reset','static') else ref)
    receipt=None
    if i%4==0:
        assert spent==0
        receipt=policy(mode,state,rank,ref,cfg['coins'][(i-32)//4],i-32)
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
        rule='paired-horizon.v1',coins=c['coins'])
    if mode=='shuffle':cfg['swaps']=c['swaps']
    return cfg


def score(mode,c,cfg,t,ids,*,protocol=PROTOCOL,inputs_hash=INPUTS,policy=acquisition):
    assert t['protocol']==protocol and t['inputs']==inputs_hash and t['key']==c['key']
    assert len(t['checkpoints'])==3 and len(c['values'])==96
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
        a=plan(cfg,i,worlds,mass,offers,spent,last,anchor,state,policy)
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
            state=init(mode if mode in ('frozen','reset','static') else 'impact',mass)
            losses=[0.]*len(state['kernels'])
        if i%4==3:
            if i<32 or mode in ('tree','fair','entropy'):assert spent==1
            elif mode=='noRead':assert spent==0
            else:assert spent in (0,1)
            spent=0
        if (i+1)%32==0:
            check(next(checks),dict(version=cfg['rule'],cfg=cfg,cursor=i+1,weights=mass,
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
        componentLoss=losses if learning else None,
        mixtureLoss=netLoss if learning else None,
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
        assert all(scores[k]['path'][:32]==scores['horizon']['path'][:32] for k in arms if k!='static')
        for k in arms:
            v=scores[k]['eval']
            assert v['unpaidGoals']-scores['frozen']['eval']['unpaidGoals']==v['wins']-v['losses'] or k=='static'
        m=meta[c['key']]
        rows.append(dict(key=c['key'],source=m['source'],order=m['order'],repeat=m['repeat'],scores=scores))
    assert files=={p.name for p in (HERE/'traces').iterdir()}
    out=summary(rows,arms)
    for k,v in out.items():print(k,v['hits'],v['unpaidGoals'],v['reads'],v['logicalNet'],v['net'])
    v=out['horizon']
    controls=[k for k in arms if k!='horizon']
    net=all(v[key]>out[k][key]+1e-10 for k in controls for key in ('net','logicalNet'))
    learning=all(v[key]>out[k][key]+1e-10 for k in controls for key in ('unpaidGoals','conditional'))
    def by(field):
        return {str(i):summary([r for r in rows if r[field]==i],arms) for i in sorted({r[field] for r in rows})}
    loo={str(i):summary([r for r in rows if r['source']!=i],arms) for i in data['eligible'] if len(data['eligible'])>1}
    src=by('source')
    def win(r,k):return r['horizon']['unpaidGoals']>r[k]['unpaidGoals']
    robust=all(all(win(r,k) for r in loo.values()) and 2*sum(win(r,k) for r in src.values())>len(src)
               for k in ['frozen','impact','short'])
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
