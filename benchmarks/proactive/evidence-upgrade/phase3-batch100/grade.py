"""Reconstruct original decisions, paid labels, costs, and paired continuations."""
import base64
import gzip
import json
import math
from pathlib import Path
import runpy
import sqlite3
import sys

from corpus import here, public_streams, sha, cutoff
from reference import compare_contract, decision, period, price, skip

prior = runpy.run_path(str(here.parent / 'phase3-batch96/grade.py'))
classify = prior['classify']
reference_plan = prior['reference']
packed = (here/'inputs.json.gz').read_bytes()
assert sha(packed) == (here/'input.sha256').read_text().strip() == 'eee6598d71de0cf488203959ca3702396a11ef2515e9a55424d9fc2c2d3698f7'
corpus = json.loads(gzip.decompress(packed))
assert corpus['streams'] == public_streams()


def observe(provider,w,chosen,receipt):
    version = dict(w['candidates'])[chosen]
    m = corpus['members'][chosen+'@'+version]
    raw = base64.b64decode(m['bytes'],validate=True)
    data = json.loads(raw)
    assert sha(raw)==m['digest'] and (data['name'],data['version'])==(chosen,version)
    decl = data.get('dependencies',{}).get(provider)
    status=classify(decl,w['version'])
    return dict(id=receipt,name=chosen,upstream=w['version'],hit=int(status=='excluded'),status=status,
                declaration=decl,eval=w['at']>cutoff)


def control_history(facts,control):
    if control=='reset': return []
    if control=='frozen': return [r for r in facts if not r['eval']]
    if control=='shuffled':
        sources=list(facts)
        first=next((i for i,r in enumerate(facts) if r['eval']),len(facts))
        for i in range(first,len(facts)-3,4): sources[i:i+4]=reversed(facts[i:i+4])
        return [{**slot,'hit':src['hit'],'declaration':src['declaration']} for slot,src in zip(facts,sources,strict=True)]
    return facts


def choose(w,facts,past,mode,control):
    # Only public offer metadata and already purchased feedback enter either model.
    names = [dict(name=n,version=v) for n,v in w['candidates']]
    visible = control_history(facts,control)
    base,why,forecast,*_ = reference_plan(dict(candidates=names,version=w['version'],evaluation=True),visible,'range',price,0,classify)
    choice,reason,c = decision(w['at'],w['version'],forecast,base,why,visible,past,mode)
    if control=='never': choice=skip
    return choice,reason,c,forecast


def slot(w,choice,predictions,receipt):
    return dict(at=w['at'],version=w['version'],choice=choice,predictions=predictions,id=receipt)


def branch(provider,windows,origin,paid,public,current,receipt,selected,forecasts):
    first=windows[origin]
    result={}
    for kind in ('visible','masked','wait'):
        facts=list(paid); past=list(public)
        purchase=kind!='wait'
        initial=0.
        if purchase:
            original=observe(provider,first,selected,receipt)
            initial=original['hit']-price
            if kind=='visible' and original['status']!='unsupported': facts.append(original)
        past.append(slot(first,selected if purchase else skip,forecasts,receipt))
        net=0.; trace=[]
        for w in windows[origin+1:]:
            if period(w['at'])!=current: break
            if not w['candidates']: continue
            choice,_,c,preds=choose(w,facts,past,'evidence','full')
            rid='branch.'+str(w['at'])
            gain=0.
            if choice!=skip:
                outcome=observe(provider,w,choice,rid)
                if outcome['status']!='unsupported': facts.append(outcome)
                gain=outcome['hit']-price
            net+=gain; past.append(slot(w,choice,preds,rid))
            trace.append(dict(at=w['at'],choice=choice,predictions=preds,available=c['available'],net=gain))
        result[kind]=dict(initial=initial,future=net,total=net+initial,trace=trace)
    result['contentGain']=result['visible']['future']-result['masked']['future']
    result['purchaseGain']=result['visible']['total']-result['wait']['total']
    return result


def simulate(provider,mode,control,originals=None):
    facts=[];past=[];cases=[];signature=[];positive=changed=blocked=0; switched=0
    paid_status={}; missed_labels=[]
    stats={label:dict(net=0.,reads=0,excluded=0,windows=0) for label in ('training','evaluation')}
    windows=corpus['streams'][provider]
    support=dict(noFutureWeek=0,lessThanTwoCredits=0,noCandidateWithBothPredecessorSigns=0,
                 bothSignsButNoPositiveDecisionValue=0,positive=0)
    for i,w in enumerate(windows):
        if not w['candidates']: continue
        at=w['at']
        choice,reason,c,preds=choose(w,facts,past,mode,control)
        receipt=originals[at]['id'] if originals else 'replay.'+str(at)
        if originals:
            d=originals[at]
            compare_contract(d['context']['allocation'],c)
            assert d['chosenModel']==choice and d['predictions']==preds and d['context']['reason']==reason
            # An information-only intervention must differ locally under identical history.
            if mode=='evidence' and at>cutoff:
                alt,_,_,_=choose(w,facts,past,'opportunity',control)
                major=w['version'].split('.')[0]
                signs={}
                for n,v in w['candidates']:
                    rows=[r for r in facts if r['name']==n]
                    signs[n]={a['hit'] for a,b in zip(rows,rows[1:])
                              if a['upstream'].split('.')[0]==b['upstream'].split('.')[0]==major}
                if not c['weeksLeft']: support['noFutureWeek']+=1
                elif c['available']<2: support['lessThanTwoCredits']+=1
                elif all(len(s)<2 for s in signs.values()): support['noCandidateWithBothPredecessorSigns']+=1
                elif any(b>1e-12 for b in c['bonuses'].values()):
                    positive+=1; support['positive']+=1
                else: support['bothSignsButNoPositiveDecisionValue']+=1
                if alt!=choice:
                    changed+=1
                    if alt!=skip and choice!=skip: switched+=1
                    elif alt==skip and choice!=skip:
                        paths=branch(provider,windows,i,facts,past,period(at),receipt,choice,preds)
                        cases.append(dict(at=at,period=period(at),receipt=receipt,paths=paths))
            if at>cutoff and c['available']==0 and c['baseChoice']!=skip: blocked+=1
        m=stats['evaluation' if at>cutoff else 'training'];m['windows']+=1
        if choice!=skip:
            assert c['available']>0
            outcome=observe(provider,w,choice,receipt)
            outcomes=paid_status.setdefault(choice,[])
            if at>cutoff and outcome['status']=='unsupported':
                missed_labels.append(dict(at=at,consumer=choice,priorPurchases=len(outcomes),
                                          priorUnsupported=outcomes.count('unsupported')))
            outcomes.append(outcome['status'])
            if outcome['status']!='unsupported': facts.append(outcome)
            m['reads']+=1; m['excluded']+=outcome['hit']; m['net']+=outcome['hit']-price
        past.append(slot(w,choice,preds,receipt))
        signature.append([at,choice,preds,c['available']])
    return dict(segments=stats,positiveBonusWindows=positive,changedByBonus=changed,
                changedCandidate=switched,blockedBaseBuys=blocked,extraPurchases=cases,eligibility=support,
                heldOutUnlabelledPurchases=missed_labels),signature


def opportunity(provider,evidence):
    labels={s:0 for s in ('excluded','allowed','absent','unsupported')}
    available=0; by_period={}
    for w in corpus['streams'][provider]:
        if w['at']<=cutoff: continue
        hit=False
        for n,v in w['candidates']:
            sample=observe(provider,w,n,'scorer-only')
            status=classify(sample['declaration'],w['version'])
            labels[status]+=1; hit |= bool(sample['hit'])
        if hit:
            available+=1
            t=period(w['at']); by_period[t]=by_period.get(t,0)+1
    committed={}
    for at,choice,_,_ in evidence:
        if at<=cutoff and choice!=skip:
            t=period(at); committed[t]=committed.get(t,0)+1
    upper=sum(min(count,2-committed.get(t,0)) for t,count in by_period.items())
    return dict(candidateLabels=labels,detectableWindows=available,creditLimitedOracleHits=upper,oracleNet=upper*(1-price))


def audit_receipts(armroot,mode):
    acks=[json.loads(line) for line in gzip.open(armroot/'acks.jsonl.gz')]
    index={(a['provider'],a['at']):a for a in acks}
    db=sqlite3.connect(':memory:'); db.row_factory=sqlite3.Row
    try:
        db.deserialize(gzip.decompress((armroot/'ledger.sqlite.gz').read_bytes()))
        receipts={}; metrics={}; attempts=set()
        for provider,windows in corpus['streams'].items():
            cursor=0; metrics[provider]={}
            for w in windows:
                if not w['candidates']: continue
                at=w['at']
                row=db.execute('SELECT * FROM decisions WHERE tenant=? AND provider=? AND at=?',('replication',provider,at)).fetchone()
                receipt=json.loads(row['receipt']);rid=row['id'];ctx=receipt['context']
                receipts[provider,at]=receipt
                message=index[provider,at];ack=message['ack']
                assert ack['digest']==sha(row['receipt'].encode()) and receipt['id']==rid
                assert receipt['nodeId']=='review1.'+prior['digest_key'](['replication',provider,at])
                assert ctx['tenant']=='replication' and ctx['at']==at and ctx['provider']==provider and ctx['upstream']==w['version']
                assert ctx['evidenceCursor']==cursor and ctx['price']==price and ctx['evaluation'] is True
                assert ctx['candidates']==[dict(name=n,version=v,digest=corpus['members'][n+'@'+v]['digest']) for n,v in w['candidates']]
                assert receipt['budget']==dict(tokens=0,cost=price,wallClockMs=None)
                assert receipt['policyVersion']=='transported-release-review.v2/range/credits.v1/'+mode
                chosen=receipt['chosenModel']
                assert receipt['candidates']==[n for n,v in w['candidates']]+[skip]
                assert ack['choice']==chosen and chosen in receipt['candidates']
                assert receipt['behaviorProbabilities']=={n:int(n==chosen) for n in receipt['candidates']}
                m=metrics[provider].setdefault('training' if at<=cutoff else 'evaluation',
                    dict(windows=0,reads=0,excluded=0,net=0.,cost=0.,unlabelledGrants=0,forecastCount=0,unlabelledCandidates=0,
                         squaredError=0.,reasoningMs=0.,readMs=0.,gatewayWallMs=0.))
                assert all(math.isfinite(t) and t>=0 for t in (row['elapsed'],message['wallMs']))
                m['windows']+=1;m['reasoningMs']+=row['elapsed'];m['gatewayWallMs']+=message['wallMs']
                grant=db.execute('SELECT * FROM grants WHERE decision=?',(rid,)).fetchone()
                for n,v in w['candidates']:
                    target=observe(provider,w,n,rid)
                    if target['status']!='unsupported':
                        m['squaredError']+=(target['hit']-receipt['predictions'][n])**2;m['forecastCount']+=1
                    else: m['unlabelledCandidates']+=1
                    if n!=chosen: continue
                    assert grant['bytes']==base64.b64decode(corpus['members'][n+'@'+v]['bytes']) and grant['failure'] is None
                    assert grant['seq']>cursor and grant['attempt'].startswith('attempt.') and grant['attempt'] not in attempts
                    assert grant['operation']=='op1.'+prior['digest_key'](['replication',receipt['nodeId'],'read/'+n+'@'+v])
                    assert math.isfinite(grant['elapsed']) and grant['elapsed']>=0
                    assert ack['declarationStatus']==target['status'] and ack['projection']=='recorded'
                    assert ack['evidenceKind']==('capability-failure' if target['status']=='unsupported' else 'tool-completed')
                    attempts.add(grant['attempt']); cursor=grant['seq']
                    m['reads']+=1;m['cost']+=price;m['excluded']+=target['hit'];m['net']+=target['hit']-price
                    m['readMs']+=grant['elapsed'];m['unlabelledGrants']+=int(target['status']=='unsupported')
                if chosen==skip: assert grant is None and ack['evidenceKind']=='not-executed' and ack['declarationStatus'] is None
            for m in metrics[provider].values():
                s=m.pop('squaredError');m['brier']=s/m['forecastCount'] if m['forecastCount'] else None
        assert len(acks)==len(index)==len(receipts)==db.execute('SELECT count(*) FROM decisions').fetchone()[0]
        assert len(attempts)==db.execute('SELECT count(*) FROM grants').fetchone()[0]
        return receipts,metrics
    finally: db.close()


def grade(root):
    scores={}; diagnostics={};signatures={}
    for arm in ('arrival','opportunity','evidence','resumed'):
        mode='evidence' if arm=='resumed' else arm
        receipts,metrics=audit_receipts(root/arm,mode)
        scores[arm]=metrics;diagnostics[arm]={};signatures[arm]={}
        for provider in corpus['streams']:
            rows={at:d for (p,at),d in receipts.items() if p==provider}
            result,signature=simulate(provider,mode,'full',rows)
            for label,m in result['segments'].items():
                assert all(value==metrics[provider][label][k] for k,value in m.items())
            diagnostics[arm][provider]=result;signatures[arm][provider]=signature
    assert signatures['evidence']==signatures['resumed']
    controls={p:{c:simulate(p,'evidence',c)[0]['segments'] for c in ('frozen','reset','shuffled','never')} for p in corpus['streams']}
    comparisons={}
    for p in corpus['streams']:
        e=scores['evidence'][p]; a=scores['arrival'][p]; o=scores['opportunity'][p]
        cases=diagnostics['evidence'][p]['extraPurchases']
        comparisons[p]=dict(heldOutVsArrival=e['evaluation']['net']-a['evaluation']['net'],
                            changedChoicesVsArrival={s:sum(x[1]!=y[1] for x,y in zip(signatures['arrival'][p],signatures['evidence'][p],strict=True)
                                if (x[0]>cutoff)==(s=='evaluation')) for s in ('training','evaluation')},
                            heldOutVsOpportunity=e['evaluation']['net']-o['evaluation']['net'],
                            lifetimeVsArrival=sum(e[s]['net']-a[s]['net'] for s in e),
                            distinctExtraPeriods=len({row['period'] for row in cases}),
                            # Interventions within the same period overlap; tally only its first.
                            independentContentGain=(sum(next(row for row in cases if row['period']==t)['paths']['contentGain']
                                                       for t in {r['period'] for r in cases}) if cases else None))
    enough=sum(m['distinctExtraPeriods'] for m in comparisons.values())>=3
    promote=(enough and sum(m['independentContentGain'] or 0 for m in comparisons.values())>0 and
             all(m['heldOutVsArrival']>0 and m['heldOutVsOpportunity']>0 and m['lifetimeVsArrival']>=0 for m in comparisons.values()))
    return dict(scores=scores,diagnostics=diagnostics,controls=controls,comparison=comparisons,
                heldOutOpportunity={p:opportunity(p,signatures['evidence'][p]) for p in corpus['streams']},promote=promote)


if __name__=='__main__':
    if not __debug__: raise RuntimeError('assertions must be enabled')
    root=Path(sys.argv[1]) if len(sys.argv)>1 else here
    print(json.dumps(grade(root),indent=2))
