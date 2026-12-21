"""Reconstruct every branch independently. Outcome-only fields are read after
rebuilding the acquisition rule and pre-action forecasts from earlier facts.
"""
from base64 import b64encode
from collections import Counter
from itertools import product
from math import fsum,isfinite,log,exp
import gzip,json,sys
from data import HERE,FOLLOWUP as PROTOCOL,sha,spec,materialize

INPUTS='6ac923c72713aa3a0ac079a8864c51af72e6dc289aa84d92f6bba1afd9b2e8fc'
S=['s0','s1']
GRID=2**48
LO,HI=GRID//20,19*GRID//20
L,H=LO/GRID,HI/GRID
MODEL='70a63f82e5117f5b6edea21f562b880aab3b514018c58de744d8ff89e02258ea'
MID='/margin-response.v1/margin-model.'+MODEL
END='/query-budget.1/tracking-task-evidence.v1/half-life.8/epsilon-uniform-48.v1/action-entropy.paired-stream'
VERSION='valid-config-change.v1/full'+MID+'/task-window.v1'+END
OFF='stream.no-read.v1'
P=(188/508+369/580)/2
ZERO=1e-12
def encode(v):return json.dumps(v,separators=(',',':'),sort_keys=True).encode()
def content(rev,value):return json.dumps(dict(schema='config.v1',revision=rev,value=value,unit='ms'),separators=(',',':')).encode()
def check(x,y):
    if type(y)==float:
        assert type(x) in (float,int) and isfinite(x) and abs(x-y)<2e-12,(x,y)
    elif type(y)==dict:
        assert type(x)==dict and x.keys()==y.keys(),(set(x or {})^set(y))
        for k,v in y.items():check(x[k],v)
    elif type(y)==list:
        assert type(x)==list and len(x)==len(y)
        for a,b in zip(x,y):check(a,b)
    else:assert type(x)==type(y) and x==y,(x,y)


def states(independent):
    # Integer construction, all masses are multiples of 1/400.
    rows=[]
    for x,y,z in product(range(1,10,2),range(1,10,2),[0] if independent else [-1,0,1]):
        joint=4*x*y
        if z:joint=x*y+30*(min(x,y) if z==1 else max(0,x+y-10))
        cells=(400-40*x-40*y+joint,40*y-joint,40*x-joint,joint)
        assert min(cells)>0 and sum(cells)==400
        rows.append(tuple(v/400 for v in cells))
    return rows


def posterior(worlds,mass,labels):
    observed=[k for k,y in enumerate(labels) if y is not None]
    if len(observed)==2:like=[p[2*labels[0]+labels[1]] for p in worlds]
    elif observed:
        k=observed[0]
        q=[p[2-k]+p[3] for p in worlds]
        like=q if labels[k] else [1-r for r in q]
    else:like=[1.]*len(worlds)
    joint=[p*w for p,w in zip(like,mass)]
    return [(23*x/fsum(joint)+1/len(mass))/24 for x in joint]


def predictor(worlds,mass):
    return [fsum(p*w for p,w in zip(col,mass)) for col in zip(*worlds)]


def observe(joint,labels):
    return fsum(joint[k] for k in range(4) if all(y is None or y==bool(k>>j&1)
        for j,y in enumerate(reversed(labels))))


def plan(mode,cfg,i,worlds,mass,offers,spent,last,anchor,loss):
    probs=predictor(worlds,mass)
    buy=mode!='passive' and (mode!='noProbe' or i<32) and i%4==0
    props={}
    assert not buy or not spent
    pref=int(probs[1]>probs[2]+ZERO)
    if i>=32:
        frozen=int(anchor[1]>anchor[2]+ZERO)
        shadow=probs
        odds=loss[0]-loss[1] if mode not in ('static','reset','anchor','track') else 0.
        weight=0. if mode=='anchor' else 1. if mode in ('track','reset','static') else exp(odds)/(1+exp(odds))
        probs=[x+(y-x)*weight for x,y in zip(anchor,shadow,strict=True)]
        current=int(probs[1]>probs[2]+ZERO)
        if mode not in ('reset','track') and abs(probs[1]-probs[2])<=ZERO:current=frozen
        choice=frozen if buy else current
        props['comparison']=dict(anchor=anchor,shadow=shadow,weight=weight,logOdds=odds,reference=frozen,
            proposal=pref,preferred=choice,joint=probs)
        pref=choice
    x,y=probs[2]+probs[3],probs[1]+probs[3]
    u,v=S[pref],S[1-pref]
    laws=dict(base={u:H,v:1-H},redirect={u:L,v:1-L})
    base=sum(laws['base'][s]*p for s,p in zip(S,(x,y)))
    # Integrate realized actions over the four cells directly.
    inspect=0.
    for k,prob in enumerate(probs):
        hit=[k>>1,k&1]
        action=laws['base' if hit[pref] else 'redirect']
        inspect+=prob*sum(action[s]*z for s,z in zip(S,hit))
    gross=10.5*(inspect-base)
    reservation=0.
    for _ in range(3-i%4):
        if offers:reservation=fsum(max(g-.4,reservation) for g in offers)/len(offers)
    task=cfg['series']+'-'+str(i)
    at=10000+i*3000
    key='inspect:'+u
    return dict(**props,version='paired-switch.v1/'+mode,tenantId='paired',series=cfg['series'],id=task,at=at,
        deadlineAt=at+2000,previous=last,roles=S,ordered=[u,v],phase='train' if i<32 else 'eval',
        candidates=['none'] if spent else ['none',key],selected=key if buy else 'none',enable=buy,
        probabilities={'none':1} if spent else {'none':int(not buy),key:int(buy)},
        joint=probs,forecasts=dict(s0=x,s1=y),discordance=probs[1]+probs[2],
        predictedHits={'none':base} if spent else {'none':base,key:inspect},actionLaw=laws,
        price=.4,gross=gross,net=gross-.4,wait=reservation,offerHistory=list(offers),
        budget=dict(group=i//4,remaining=1-spent,actions=1,modelTokens=0,maxCredits=2.2 if spent else 2.6),
        assumption='stable revisions within task, empirical future offers, exogenous files',returnBoundClaimed=False)


def native(w,i,a,c,ids):
    st=w['saved']
    read=a['enable']
    u,v=order=a['ordered']
    task=a['id']
    at=a['at']
    info='value' if read else 'none'
    check(st['config'],dict(acquisitionRule='margin-response.v1',tenantId='paired',scopes=order,seed=17,
        mode='full',objective='valid-config',information='value',forecast='task-window',trainingInformation='none',
        informationBudget=1,conditionalMemory=dict(version='tracking-task-evidence.v1',halfLifeTasks=8),
        actionSampling='epsilon-uniform-48.v1',actionEntropy=dict(method='host-uniform-48.v1',sourceId='paired-stream')))
    assert len(st['records'])==1 and st['version']=='file-change-domain.v1'
    if read:assert 'policyRevisions' not in st
    else:
        rev,=st['policyRevisions']
        assert rev['id']==OFF and rev['information']=='none' and rev['previousId']==VERSION
        assert rev['activatedAt']==at and rev['firstRecord']==0
    r=st['records'][0]
    check(r['task'],dict(id=task,phase='eval',windowStart=at,windowEnd=at+1000,deadlineAt=at+2000,remainingTasks=1))
    assert r['baseline']==st['initial']==dict.fromkeys(S,b64encode(content(0,1)).decode())
    q=r['information']['decision']
    p=r['priorDecision']
    act=r['decision']
    assert json.loads(w['before'])==[p,q] and json.loads(w['decision'])==act
    assert q['context']['parentDecisionId']==p['id']==act['context']['priorDecisionId']
    assert act['context']['informationDecisionId']==q['id']
    assert p['policyVersion']==act['policyVersion']==(VERSION if read else OFF)
    assert q['policyVersion']=='file-information.v1/'+info+MID+('' if read else '/'+OFF)+END
    for d in (p,q,act):
        assert d['id'] not in ids and d['nodeId']==task and d['at']==(at+1000 if d is act else at)
        ids.add(d['id'])
        assert d['budget']==dict(tokens=0,cost=None,wallClockMs=2000)
        check(d['context']['resourceBudget'],dict(unit='work-credit',total=2.6,modelTokens=0,actionAttempts=1,informationAttempts=1))
    assert p['taskType']==act['taskType']=='verified-file-change' and q['taskType']=='file-information-choice'
    check(p['predictions'],dict.fromkeys(S,P))
    check(q['context']['priorPredictions'],p['predictions'])
    for d in (p,act):
        g=d['context']['temporalGoal']
        assert g['sources']==[] and g['modelDigest']==MODEL and g['posterior']==[.5,.5]
        assert d['candidates']==order
    keys=['none']+(['inspect:'+u,'inspect:'+v] if read else [])
    assert q['candidates']==keys and q['chosenModel']==a['selected']
    check(q['behaviorProbabilities'],{k:int(k==a['selected']) for k in keys})
    assert q['context']['quotedCost']==.4 and ('temporalPlan' in q['context']) is read
    lift=(H-L)*P*(1-P)
    check(q['predictions'],{k:P if k=='none' else P+lift for k in keys})
    check(q['context']['predictedGain'],{k:0. if k=='none' else 10.5*lift-.4 for k in keys})
    if read:
        check(q['context']['temporalPlan'],dict(version='margin-response.v1',modelDigest=MODEL,
            remainingTasks=1,horizon=1,now=P,wait=P,base=P,immediate=[P+lift]*2,purchase=[P+lift]*2,
            currentActionLocked=False,consumer='verified-margin.v1',gridIntervals=64,terminal=True,returnBoundClaimed=False))
    observation=r['observation']
    raw={s:content(1,y) for s,y in zip(S,c['values'][i])}
    truth={s:0<=y<=1000 for s,y in zip(S,c['values'][i])}
    assert observation['files']=={s:b64encode(x).decode() for s,x in raw.items()} and observation['at']==at+1000
    inspected=r['information'].get('observation')
    assert r['information']['attempts']==int(read) and r['information']['policy']==info
    final=dict.fromkeys(S,P)
    if read:
        final[u]=int(truth[u])
        check(inspected,dict(version='file-inspection.v1',scope=u,decisionId=q['id'],taskId=task,at=at+1000,
            operationId=r['information']['operationId'],bytes=observation['files'][u],digest=sha(raw[u]),qualifies=truth[u]))
    else:assert inspected is None
    check(act['predictions'],final)
    for j,(d,cut) in enumerate([(p,HI),(act,LO if read and not truth[u] else HI)]):
        draw=c['draws'][i][j]
        check(d['context']['actionRandomization'],dict(method='host-uniform-48.v1',sourceId='paired-stream',
            numerator=draw,stage='action' if j else 'prior'))
        check(d['context']['actionDistribution'],dict(version='epsilon-uniform-48.v1',grid=GRID,
            preferred=u if cut==HI else v,thresholds={u:cut,v:GRID}))
        assert d['behaviorProbabilities']=={u:cut/GRID,v:1-cut/GRID}
        assert d['chosenModel']==(u if draw<cut else v)
        check(d['context']['expectedNetValue'],{s:10.5*z-2.2-.4*j*read for s,z in d['predictions'].items()})
    chosen=act['chosenModel']
    hit=truth[chosen]
    ref=u if c['draws'][i][1]<HI else v
    if read:
        check(act['context']['response'],dict(version='same-draw-response.v1',priorId=p['id'],
            reference=ref,redirected=ref!=chosen,inspected=u))
    else:assert 'response' not in act['context']
    operations={x['id']:x for x in st['operations']['records']}
    assert len(operations)==len(st['operations']['records'])==len(w['artifacts'])==1+read
    for query in range(1+read):
        space='inspect-config-v1' if query else 'verify-valid-config-v1'
        op='op1.'+sha(encode(['paired',task,space]))
        assert op not in ids and op==(r['information'] if query else r)['operationId']
        ids.add(op)
        operation=operations[op]
        assert operation['identity']==dict(tenantId='paired',instanceId=task,occurrence=space)
        tool='file_change_inspection' if query else 'file_change_manifest'
        args=dict(taskId=task,decisionId=q['id'] if query else act['id'],scope=u if query else chosen)
        assert operation['binding']==sha(encode([tool,args]))
        assert len(operation['attempts'])==1
        attempt=operation['attempts'][0]
        assert attempt['id'] not in ids and attempt['startedAt']==at+1000 and attempt['state']=='tool-completed'
        ids.add(attempt['id'])
        assert operation['state']==('effect-confirmed' if query else 'goal-verified' if hit else 'tool-completed')
        f=w['artifacts'][op+'.json']
        if query:assert json.loads(f)==inspected
        else:
            assert f==observation['artifact']
            assert json.loads(f)==dict(version='valid-config-change.v1',operationId=op,digest=sha(raw[chosen]),**args)
    costs=dict(reasoning=.2,waiting=.1,action=1,verification=.4,failure=0 if hit else .5,information=.4 if read else 0)
    work=fsum(costs.values())
    check(r['verdict'],dict(status='goal-achieved' if hit else 'goal-not-achieved',goalAchieved=hit,
        reason='verified-valid-configuration-change' if hit else 'configuration-schema-invalid',changed=dict.fromkeys(S,True),
        accepted=truth,conditionalEligible=True,costs=dict(**costs,total=work),netValue=10*hit-work))
    assert r['applied'] and hit>=truth[ref]
    return r,truth,int(hit),int(hit)-int(truth[ref]),work

def score(mode,c,t,ids):
    assert t['protocol']==PROTOCOL and t['inputs']==INPUTS and t['key']==c['key'] and len(t['windows'])==96
    assert t['node'].startswith(('v22.','v24.'))
    cfg=t['cfg']
    expected=dict(series=cfg['series'],mode=mode,firstAt=10000,tenantId='paired',scopes=S,rule='paired-switch.v1')
    if mode=='shuffle':expected['swaps']=c['swaps']
    check(cfg,expected)
    anchor=None
    loss=[0.,0.,0.]
    decisions=[]
    assert cfg['series'] not in ids
    ids.add(cfg['series'])
    worlds=states(mode=='independent')
    initial=[1/len(worlds)]*len(worlds)
    mass=initial
    offers=[]
    last=None
    spent=0
    meter=dict(user=0,system=0,wall=0)
    totals={'train':Counter(),'eval':Counter()}
    checks=iter(t['checkpoints'])
    path=[]
    for i,w in enumerate(t['windows']):
        if i%4==0:spent=0
        a=plan(mode,cfg,i,worlds,mass,offers,spent,last,anchor,loss)
        receipt=json.loads(w['receipt'])
        check(receipt,a)
        r,y,hit,rescue,work=native(w,i,a,c,ids)
        assert work<=a['budget']['maxCredits']+1e-12
        q=r['information']['decision']
        act=r['decision']
        last=act['id']
        chosen=act['chosenModel']
        paid=int(a['enable'])
        spent+=paid
        u=a['ordered'][0]
        extra=bool(paid and u!=chosen)
        labels=[None,None]
        sources=[]
        learning=mode!='static' and (i<32 or mode not in ('reset','anchor'))
        if learning:
            labels[S.index(chosen)]=y[chosen]
            sources.append(last)
            if extra and (mode!='blind' or i<32):
                labels[S.index(u)]=y[u]
                sources.append(q['id'])
            if mode=='shuffle' and i>=32 and c['swaps'][i]:labels.reverse()
        check(w['result'],dict(decisionId=last,priorId=r['priorDecision']['id'],queryId=q['id'],
            operationId=r['operationId'],attempts=paid,observedAt=a['at']+1000,sources=sources,labels=labels))
        if i>=32 and learning:
            # Score archived, pre-action forecasts against the feedback the
            # particular learner actually consumed. Full outcomes remain offline.
            p=receipt['comparison']
            f,s=[observe(p[key],labels) for key in ('anchor','shadow')]
            wgt=exp(loss[0]-loss[1])/(1+exp(loss[0]-loss[1]))
            mix=(1-wgt)*f+wgt*s
            if mode not in ('track',):
                check(observe(receipt['joint'],labels),mix)
            loss[0]-=log(f)
            loss[1]-=log(s)
            loss[2]-=log(mix)
            assert loss[2]<=min(loss[:2])+log(2)+1e-10
            check(loss[2],-log(.5*(exp(-loss[0])+exp(-loss[1]))))
        if i>=32 and mode=='blend' and not paid:
            p=receipt['comparison']
            ref=p['reference']
            ask=p['proposal']
            if ask!=ref:
                gap=int(y[S[ask]])-int(y[S[ref]])
                # The grid numerator is a draw on the ordered list. The
                # low-probability tail selects the less preferred role.
                diff=gap*(1 if c['draws'][i][1]<HI else -1)
                accepted=int(a['ordered'][0]==S[ask])
                change=hit-int(y[S[ref if c['draws'][i][1]<HI else 1-ref]])
                assert change==accepted*diff
                def margin(key):return (2*H-1)*(p[key][2-ask]-p[key][2-ref])
                decisions.append(dict(index=i,accepted=accepted,actualDelta=change,alternativeDelta=diff,
                    expectedDelta=(2*H-1)*gap,predicted=margin('joint'),shadowPredicted=margin('shadow'),
                    frozenPredicted=margin('anchor'),weight=p['weight']))
        if learning:
            mass=posterior(worlds,mass,labels)
            offers=(offers+[a['gross']])[-16:]
        if i==31:anchor=predictor(worlds,mass)
        if mode=='reset' and i>=31:mass,offers=initial,[]
        if i in (31,63,95):
            odds=loss[0]-loss[1] if mode not in ('static','reset','anchor','track') else 0.
            check(next(checks),dict(version='paired-switch.v1',cfg=cfg,cursor=i+1,weights=mass,
                anchor=anchor,logOdds=odds,offers=offers,spent=0,previous=last,pending=None))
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
        path.append([int(u[-1]),paid,int(chosen[-1]),hit,rescue,int(extra)])
    assert next(checks,None) is None
    for k,cap in spec()['cap'].items():
        assert totals['train'][k]+totals['eval'][k]<=cap,(mode,c['key'],k,cap)
    report=dict(**totals,path=path)
    if mode in ('blend','noProbe','passive','track','blind','shuffle'):
        report['observedLoss']=dict(anchor=loss[0],shadow=loss[1],mixture=loss[2],
            excess=loss[2]-min(loss[:2]),hypothetical=mode=='track')
    if mode=='blend':report['decisions']=decisions
    return report


def compare(scores):
    paths={k:v['path'] for k,v in scores.items()}
    for mode in ('blind','anchor','reset','track','shuffle','noProbe'):
        assert paths[mode][:32]==paths['blend'][:32]
    for mode in paths:
        assert all(bool(o[1])==(i%4==0 and mode!='passive' and (i<32 or mode!='noProbe')) for i,o in enumerate(paths[mode]))
    for mode in ('blind','track','anchor','reset','shuffle'):
        assert paths[mode][32::4]==paths['blend'][32::4]
    result={}
    for b in paths:
        if b=='blend':continue
        windows=list(zip(paths['blend'][32:],paths[b][32:],strict=True))
        delta=[x[3]-y[3] for x,y in windows]
        off=[i for i,(x,y) in enumerate(windows) if not x[1] and not y[1]]
        assert len(off)==48
        few=sum(x[1]-y[1] for x,y in windows)
        check(scores['blend']['eval']['logicalNet']-scores[b]['eval']['logicalNet'],float(10.5*sum(delta)-.4*few))
        result[b]=dict(delta=delta,unpaid=len(off),later=sum(delta[k] for k in off),
            changed=sum(windows[k][0][2]!=windows[k][1][2] for k in off),
            won=sum(delta[k]>0 for k in off),lost=sum(delta[k]<0 for k in off))
    assert result['anchor']['later']==sum(d['actualDelta'] for d in scores['blend']['decisions'])
    return result


def breakdown(rows):
    def subgroup(which):
        sub=[v for r in rows for v in r['scores']['blend']['decisions'] if v['accepted']==which]
        return dict(n=len(sub),wins=sum(v['alternativeDelta']>0 for v in sub),
            losses=sum(v['alternativeDelta']<0 for v in sub),
            **{k:fsum(d[k] for d in sub) for k in ('expectedDelta','predicted','frozenPredicted',
                'shadowPredicted','actualDelta','alternativeDelta')})
    return dict(allow=subgroup(1),decline=subgroup(0))


def summary(rows,arms):
    numbers={}
    for a in arms:
        total=Counter()
        for r in rows:total.update(r['scores'][a]['eval'])
        for k in ['logLoss','brier','brier0','brier1','discordanceBrier']:total[k]/=total['actions']
        numbers[a]={k:round(v,9) for k,v in total.items()}
    effects={a:{k:sum(r['effects'][a][k] for r in rows) for k in ('unpaid','later','changed','won','lost')}
             for a in rows[0]['effects']}
    return dict(arms=numbers,effects=effects,switches=breakdown(rows))


def load():
    raw=(HERE/'inputs.json').read_bytes()
    assert sha(raw)==INPUTS and json.loads(raw)==materialize()
    return json.loads(raw),spec()


def grade():
    data,cfg=load()
    rows=[]
    ids=set()
    arms=cfg['arms']
    expected=set()
    registered=[m for m in cfg['cases'] if m['source'] in data['eligible']]
    for c,meta in zip(data['cases'],registered,strict=True):
        assert c['key']==meta['key']
        scores={}
        for mode in arms:
            f=HERE/'traces'/(c['key']+'-'+mode+'.json.gz')
            expected.add(f.name)
            with gzip.open(f) as g:t=json.load(g)
            try:scores[mode]=score(mode,c,t,ids)
            except Exception:
                print(f.name,flush=True)
                raise
        rows.append(dict(key=c['key'],source=meta['source'],order=meta['order'],scores=scores,effects=compare(scores)))
    assert expected=={p.name for p in (HERE/'traces').iterdir()}
    total=summary(rows,arms)
    eligible=data['eligible']
    bySource={str(i):summary([r for r in rows if r['source']==i],arms) for i in eligible}
    delete={str(i):summary([r for r in rows if r['source']!=i],arms) for i in eligible if len(eligible)>1}
    order=[summary(rows[k::2],arms) for k in range(2)]
    x=total['arms']
    def better(group,b,keys=('hits','net','logicalNet')):
        return all(group['arms']['blend'][k]>group['arms'][b][k] for k in keys)
    def primary(group):
        return all(better(group,b) for b in ('anchor','track','blind','noProbe','reset','static','passive')) and all(
            group['effects'][b]['later']>0 for b in ('anchor','track','blind'))
    passed=len(eligible)>=3 and primary(total) and better(total,'shuffle') and all(
        better(z,b,['net']) for z in list(delete.values())+order for b in ('anchor','blind')) and total['switches']['allow']['expectedDelta']>0
    print(total['effects'])
    for k,y in x.items():print(k,*(y[n] for n in ['hits','reads','rescues','net','logicalNet','logLoss','discordanceBrier']))
    print(total['switches'])
    return dict(protocol=PROTOCOL,inputs=INPUTS,initialStudy='stopped',pooled=total,bySource=bySource,omitSource=delete,
        order=order,sourcePass={k:primary(v) for k,v in bySource.items()},pooledPass=primary(total),
        meetsPromotionCriteria=passed,promotion=False,paths=rows)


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
