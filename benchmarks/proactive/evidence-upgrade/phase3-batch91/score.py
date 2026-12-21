"""Independent reconstruction of all pre-action forecasts, shared observations and fork outcomes."""
import argparse
import base64
import copy
import importlib.util
import json
import math
from pathlib import Path
import re
from audit import data,here,ms,protocol,sha,unpack,verify

spec=importlib.util.spec_from_file_location('reference_range',here.parent/'phase3-batch80/score.py')
truth=importlib.util.module_from_spec(spec);spec.loader.exec_module(truth)
decode=lambda s:base64.b64decode(s,validate=True)
parse=lambda s:json.loads(decode(s))
encode=lambda v:json.dumps(v,separators=(',',':'),ensure_ascii=False)
skip='@skip'
price=protocol['price'];horizon=protocol['horizon']


def windows(provider):
    rows=data['streams'][provider]
    return [dict(index=i,at=r['at'],version=r['version'],remaining=len(rows)-i,evaluation=r['at']>ms(protocol['split']),
          candidates=[dict(name=n,version=v,**{k:data['members'][n+'@'+v][k] for k in ('digest','integrity')}) for n,v in r['candidates']])
          for i,r in enumerate(rows)]


def group(w,c):
    return w['version'].split('.')[0]+'/'+'.'.join(c['version'].split('.')[:2])


def fit(calendar,i,paid,arm):
    w=calendar[i]
    samples=[] if arm in ('reset','erased') else [r for r in paid if r['bit'] is not None and (arm not in ('frequency','frozen') or not r['evaluation'])]
    sources=list(samples)
    if arm=='shuffled':
        first=next((n for n,r in enumerate(samples) if r['evaluation']),len(samples))
        for k in range(first,len(samples)-3,4):sources[k:k+4]=samples[k:k+4][::-1]
    details,prob={}, {skip:0}
    for c in w['candidates']:
        n=c['name'];ctx=group(w,c)
        previous=[(j,group(p,v)) for j,p in enumerate(calendar[:i]) for v in p['candidates'] if v['name']==n]
        changed=bool(previous and previous[-1][1]!=ctx)
        pairs=[(s,o) for s,o in zip(samples,sources) if s['name']==n]
        current=[o['bit'] for s,o in pairs if s['ctx']==ctx];old=[o['bit'] for s,o in pairs if s['ctx']!=ctx]
        if arm=='frequency':
            alpha=1+sum(current)+sum(old);beta=1+len(current)+len(old)-sum(current)-sum(old)
        else:
            q=(1+sum(old))/(2+len(old))
            alpha=2*q+sum(current);beta=2*(1-q)+len(current)-sum(current)
        p=alpha/(alpha+beta)
        future=min(horizon,len(calendar)-i-1)*(1+sum(j>=i-24 for j,_ in previous))/(2+min(i,24))
        after_yes=(alpha+1)/(alpha+beta+1);after_no=alpha/(alpha+beta+1)
        gain=future*max(0,p*max(0,after_yes-price)+(1-p)*max(0,after_no-price)-max(0,p-price))
        score=p-price+(gain if changed and arm in ('acquire','frozen','reset','erased','shuffled') else 0)
        details[n]=dict(context=ctx,changed=changed,p=p,futureVisits=future,futureGain=gain,score=score,
                        origins=[o['id'] for _,o in pairs],slots=[s['id'] for s,_ in pairs])
        prob[n]=None if arm in ('always','never') else p
    names=sorted(details);top=names[0]
    for n in names:
        if details[n]['score']>details[top]['score']+1e-12:top=n
    if not w['evaluation']:chosen=min(names,key=lambda n:(sum(r['name']==n for r in paid),n))
    elif arm in ('always','never'):chosen=names[0] if arm=='always' else skip
    else:chosen=top if details[top]['score']>1e-12 else skip
    return chosen,details,prob


def new_metrics():
    return dict(windows=0,reads=0,alerts=0,skips=0,allowed=0,unsupported=0,absent=0,bytes=0,net=0,
                forecasts=0,brierSum=0,visitForecasts=0,visitSquaredError=0,reasoningMs=0,waitingMs=0,actionMs=0)


def label(ref,provider,version):
    member=data['members'][ref['name']+'@'+ref['version']]['bytes']
    doc=json.loads(decode(member));decl=doc.get('dependencies',{}).get(provider)
    ok=truth.truth(decl,version)
    status=('absent' if decl is None else 'unsupported') if ok is None else 'allowed' if ok else 'excluded'
    return member,decl,status


def path_score(provider,calendar,run,lo,hi,arm,seed,seen,*,forced=None,retain=False):
    paid,anchor=copy.deepcopy(seed);assert run['seedAnchor']==anchor
    pathids,attempts=seen
    train,test=new_metrics(),new_metrics()
    prefix={};trace=[]
    records=iter(run['rows']);tenant='weekly-review/'+provider
    splitIndex=next(i for i,w in enumerate(calendar) if w['evaluation'])
    if run['restored']:assert lo==0 and run['restored']['index']==splitIndex
    for i in range(lo,hi):
        w=calendar[i]
        if run['restored'] and i==splitIndex:assert run['restored']['anchor']==anchor
        if not w['candidates']:continue
        model,stats,pred=fit(calendar,i,paid,arm)
        if retain:prefix[i]=(copy.deepcopy(paid),anchor,stats)
        mode,chosen=forced if forced else ('policy',model)
        entry=next(records);raw=decode(entry);r=json.loads(raw);d=r['decision']
        assert r['previous']==anchor and parse(r['original'])==d
        rid=d['id'];assert re.fullmatch(r'decision\.[a-f0-9-]{36}',rid) and rid not in pathids
        pathids.add(rid)
        names=[c['name'] for c in w['candidates']]+[skip]
        node=provider+'/'+str(w['at'])
        expected=dict(id=rid,at=w['at'],nodeId=node,taskType='paid-review',policyVersion=protocol['version']+'/'+arm+'/'+mode,chosenModel=chosen,
            candidates=names,predictions=pred,behaviorProbabilities={n:int(n==chosen) for n in names},budget=dict(tokens=0,cost=price,wallClockMs=60000),
            context=dict(tenant=tenant,provider=provider,window=w,price=price,modelChoice=model,statistics=stats,mode=mode))
        truth.same_numbers(d,expected)
        m=test if w['evaluation'] else train;m['windows']+=1
        for ref in w['candidates']:
            n=ref['name'];forecast=d['predictions'][n]
            if forecast is not None:
                _,_,actual=label(ref,provider,w['version'])
                m['forecasts']+=1;m['brierSum']+=(forecast-int(actual=='excluded'))**2
            visits=sum(any(c['name']==n for c in later['candidates']) for later in calendar[i+1:i+1+horizon])
            m['visitForecasts']+=1;m['visitSquaredError']+=(d['context']['statistics'][n]['futureVisits']-visits)**2
        costs=r['costs'];assert costs['tokens']==0 and costs['money'] is None
        for f in ('reasoningMs','waitingMs','actionMs'):
            assert math.isfinite(costs[f]) and costs[f]>=0;m[f]+=costs[f]
        status='not-executed'
        if chosen==skip:
            assert r['grant'] is None and costs['actionMs']==costs['waitingMs']==0;m['skips']+=1
        else:
            ref=next(c for c in w['candidates'] if c['name']==chosen);g=r['grant']
            member,decl,status=label(ref,provider,w['version'])
            assert g['member']==member;size=len(decode(member));assert 0<size<=65536 and sha(decode(member))==ref['digest']
            identity=dict(tenantId=tenant,instanceId=node,occurrence='read/'+chosen+'@'+ref['version'])
            oid='op1.'+sha(encode(list(identity.values())).encode())
            bind=sha(json.dumps(['read-release-manifest',dict(provider=provider,upstream=w['version'],consumer=ref)],
                sort_keys=True,separators=(',',':')).encode())
            aid=g['record']['attempts'][0]['id']
            assert re.fullmatch(r'attempt\.[0-9a-f-]{36}',aid) and aid not in attempts;attempts.add(aid)
            assert g['record']==dict(id=oid,identity=identity,binding=bind,state='tool-completed',cancelRequested=False,
                attempts=[dict(id=aid,state='tool-completed',evidence=ref['digest'],receiptId=rid,startedAt=w['at'],updatedAt=w['at'])])
            assert parse(g['goal'])==dict(schema='paired-declaration.v1',tenant=tenant,provider=provider,upstream=w['version'],
                ref=ref,range=decl,status=status,sourceDecision=rid,operation=oid,attempt=aid)
            paid.append(dict(id=rid,name=chosen,ctx=group(w,ref),evaluation=w['evaluation'],bit=int(status=='excluded')))
            m['reads']+=1;m['bytes']+=size;m['alerts' if status=='excluded' else status]+=1
        event=r['settled']
        assert event['decision']==d and event['at']==w['at'] and event['sequence']==1
        assert event['taskType']==d['taskType'] and event['nodeId']==node and event['chosenModel']==chosen and event['costs']==costs
        assert event['chosenPropensity']==1 and event['evidenceKind']==('not-executed' if chosen==skip else 'tool-completed')
        assert event['outcome']==(None if chosen==skip else int(status=='excluded')) and event['quality']==int(status=='excluded')
        assert event['arms']==[dict(modelId=n,estimatedProb=d['predictions'][n],wilsonLower=0,samples=0,chosen=n==chosen) for n in names]
        net=int(status=='excluded')-price*int(chosen!=skip);m['net']+=net
        trace.append(dict(index=i,id=rid,name=chosen,status=status,net=net,predictions=d['predictions']))
        anchor=sha(raw)
    assert next(records,None) is None and run['anchor']==anchor
    for f in ('actorCpuMs','hostCpuMs','hostWallMs'):assert math.isfinite(run[f]) and run[f]>=0
    for m in (train,test):
        assert m['net']==m['alerts']-price*m['reads'] and m['windows']==m['reads']+m['skips']
        b=m.pop('brierSum');v=m.pop('visitSquaredError')
        m['brier']=b/m['forecasts'] if m['forecasts'] else None
        m['visitRMSE']=(v/m['visitForecasts'])**.5 if m['visitForecasts'] else None
    return (paid,anchor),prefix,trace,dict(training=train,evaluation=test,actorCpuMs=run['actorCpuMs'],hostCpuMs=run['hostCpuMs'],
        hostWallMs=run['hostWallMs'],budgetPass=run['actorCpuMs']<=5000 and run['hostWallMs']<=60000)


def grade(provider,run):
    assert run['provider']==provider and run['binding']==sha((here/'binding.json').read_bytes())
    calendar=windows(provider);seen=set(),set();policies={};traces={};seen_training=None
    assert set(run['policies'])==set(protocol['arms'])
    for arm,path in run['policies'].items():
        _,prefix,trace,met=path_score(provider,calendar,path,0,len(calendar),arm,([],None),seen,retain=arm=='myopic')
        if arm=='myopic':seeds=prefix
        training=[(r['index'],r['name'],r['status']) for r in trace if not calendar[r['index']]['evaluation']]
        if seen_training is None:seen_training=training
        else:assert training==seen_training
        policies[arm]=met;traces[arm]=trace
    forks=iter(run['forks']);next_week=0;events=[]
    for row in traces['myopic']:
        i=row['index'];w=calendar[i]
        if i<next_week or not w['evaluation'] or i+1+horizon>len(calendar):continue
        paid,anchor,stats=seeds[i]
        changed=sorted(n for n,s in stats.items() if s['changed'])
        if not changed:continue
        target=changed[0]
        for n in changed:
            if stats[n]['futureGain']>stats[target]['futureGain']+1e-12:target=n
        f=next(forks);assert (f['index'],f['target'],f['rootDecision'])==(i,target,row['id'])
        next_week=i+1+horizon
        seed=(paid,anchor)
        def leg(key,lo,hi,base,forced=None):
            end,_,trace,metric=path_score(provider,calendar,f[key],lo,hi,'myopic',base,seen,forced=forced)
            assert metric['budgetPass']
            return end,trace,metric['evaluation']
        paid_seed,one,measure=leg('common',i,i+1,seed,('audit-read',target))
        no_seed,no,noop=leg('noPurchase',i,i+1,seed,('audit-skip',skip))
        assert one[0]['id']==f['sharedReceipt'] and measure['reads']==1 and noop['reads']==0
        blind=copy.deepcopy(paid_seed);assert blind[0][-1]['id']==f['sharedReceipt'];blind[0][-1]['bit']=None
        _,visible,v=leg('visible',i+1,next_week,paid_seed)
        _,masked,m=leg('masked',i+1,next_week,blind)
        _,skipped,s=leg('skipped',i+1,next_week,no_seed)
        assert f['visible']['seedAnchor']==f['masked']['seedAnchor']==f['common']['anchor']
        comparable=lambda z:[(r['index'],r['name'],r['status'],r['net'],r['predictions']) for r in z]
        # The continuation is myopic, so a hidden label and no exposure must produce equal choices and forecasts.
        assert comparable(masked)==comparable(skipped)
        delta=v['net']-m['net'];whole=measure['net']+v['net']-s['net']
        assert whole==measure['net']+delta
        recurrence=sum(any(c['name']==target for c in later['candidates']) for later in calendar[i+1:next_week])
        changed_choices=[a['index'] for a,b in zip(visible,masked,strict=True) if a['name']!=b['name']]
        changed_forecasts=sum(any(abs(a['predictions'][n]-b['predictions'][n])>1e-12 for n in a['predictions'])
                              for a,b in zip(visible,masked,strict=True))
        events.append(dict(index=i,at=w['at'],consumer=target,context=stats[target]['context'],targetReceipt=f['sharedReceipt'],
            triggerStatus=one[0]['status'],myopicAtTrigger=row['name'],p=stats[target]['p'],predictedFutureGain=stats[target]['futureGain'],
            predictedVisits=stats[target]['futureVisits'],actualVisits=recurrence,outcomeWindows=len(visible),changedChoices=changed_choices,
            changedForecastWindows=changed_forecasts,immediateNet=measure['net'],futureVisible=v['net'],futureMasked=m['net'],
            futureSkipped=s['net'],contentValue=delta,acquisitionNet=whole,resourceMs={k:[f[k]['actorCpuMs'],f[k]['hostCpuMs'],f[k]['hostWallMs']]
               for k in ('common','noPurchase','visible','masked','skipped')}))
    assert next(forks,None) is None
    total=lambda k:sum(e[k] for e in events)
    support=len(events)>=3 and total('actualVisits')>0
    paidCost=len(events)*price
    nets={arm:m['evaluation']['net'] for arm,m in policies.items()}
    summary=dict(events=len(events),recurringEvents=sum(e['actualVisits']>0 for e in events),changes=sum(len(e['changedChoices']) for e in events),
        changedForecastWindows=total('changedForecastWindows'),cost=paidCost,immediateNet=total('immediateNet'),contentValue=total('contentValue'),
        totalAcquisitionNet=total('acquisitionNet'),predictedFutureGain=total('predictedFutureGain'),coverage=support,
        futureGainPass=support and total('contentValue')>0,repaymentPass=support and total('contentValue')>paidCost,
        policyPass=all(m['budgetPass'] for m in policies.values()) and all(nets['acquire']>v for a,v in nets.items() if a!='acquire'),net=nets)
    return dict(summary=summary,policies=policies,events=events,distinctPhysicalDecisions=len(seen[0]),distinctPaidAttempts=len(seen[1]))


def study(folder):
    verify()
    for f,digest in json.loads((here/'binding.json').read_bytes()).items():assert sha((here/f).read_bytes())==digest,f
    assert {p.name for p in folder.glob('*.json.gz')}=={p+'.json.gz' for p in protocol['streams']}
    return {p:grade(p,unpack(folder/(p+'.json.gz'))) for p in protocol['streams']}


if __name__=='__main__':
    ap=argparse.ArgumentParser();ap.add_argument('--runs',type=Path,default=here/'runs');ap.add_argument('--out',type=Path,default=here/'results.json')
    args=ap.parse_args();result=study(args.runs)
    if args.out.exists():assert json.loads(args.out.read_bytes())==result
    else:
        with args.out.open('x',encoding='utf-8',newline='\n') as f:f.write(json.dumps(result,indent=2)+'\n')
    for p,v in result.items():print(p,v['summary'])
