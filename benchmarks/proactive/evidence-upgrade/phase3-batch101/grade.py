"""Rebuild the actor from paid prefixes; verify originals and score with held-back manifest bytes."""
import base64
from collections import defaultdict
import gzip
import hashlib
import json
import math
from pathlib import Path
import runpy
import sqlite3
import sys
from corpus import here, split

old=here.parent/'phase3-batch100'
reference=runpy.run_path(str(old/'reference.py'))
domain=runpy.run_path(str(here.parent/'phase3-batch96/grade.py'))
period=reference['period']
sha=lambda data: hashlib.sha256(data).hexdigest()
skip='@skip'
price=.25
allocations={'baseline':'opportunity','prior':'delivery-prior','learned':'delivery','resumed':'delivery'}


def read_corpus(source):
    data=(source/'inputs.json.gz').read_bytes()
    assert sha(data)==(source/'input.sha256').read_text().strip()
    return json.loads(gzip.decompress(data))


def label(data,provider,w,name):
    version=dict(w['candidates'])[name]
    ref=data['members'][name+'@'+version]
    raw=base64.b64decode(ref['bytes'],validate=True); obj=json.loads(raw)
    assert sha(raw)==ref['digest'] and (obj['name'],obj['version'])==(name,version)
    declaration=obj.get('dependencies',{}).get(provider)
    status=domain['classify'](declaration,w['version'])
    return raw,dict(retrieved=True,usable=status!='unsupported',hit=int(status=='excluded'),declaration=declaration,status=status)


def visible_rows(rows,control):
    if control=='frozen': return [r for r in rows if r['at']<=split]
    if control=='reset': return []
    if control!='shuffled': return rows
    sources=list(rows)
    first=next((i for i,r in enumerate(rows) if r['at']>split),len(rows))
    for i in range(first,len(rows)-3,4): sources[i:i+4]=reversed(rows[i:i+4])
    return [{**slot,'outcome':source['outcome']} for slot,source in zip(rows,sources,strict=True)]


def estimate(rows,field,yes,no):
    successes=sum(r['outcome'][field] for r in rows)
    return dict(successes=successes,sources=[r['id'] for r in rows],probability=(yes+successes)/(yes+no+len(rows)))


def plan(w,rows,past,mode,control='full',delivery_rows=None,*,target_model=None,training=False):
    names=[n for n,_ in w['candidates']]
    visible=visible_rows(rows,control)
    usable=[dict(id=r['id'],name=r['name'],upstream=r['upstream'],hit=r['outcome']['hit'],declaration=r['outcome']['declaration'],
                 eval=True) for r in visible if r['outcome']['usable']]
    window=dict(version=w['version'],evaluation=True,candidates=[dict(name=n,version=v) for n,v in w['candidates']])
    choice,reason,cond,*_=domain['reference'](window,usable,'range',price,0,domain['classify'])
    if target_model is not None: cond=target_model(w,visible)
    delivery=None; forecasts=dict(cond)
    if mode.startswith('delivery'):
        track=[] if mode=='delivery-prior' else (visible if delivery_rows is None else visible_rows(delivery_rows,control))
        retrieval=estimate(track[-32:],'retrieved',9,1)
        candidates={}
        for n in names:
            recent=[r for r in track if r['name']==n and r['outcome']['retrieved']][-16:]
            candidates[n]={**estimate(recent,'usable',3,1),'conditionalHit':cond[n]}
            forecasts[n]=retrieval['probability']*candidates[n]['probability']*cond[n]
        best=sorted(names)[0]
        for n in sorted(names)[1:]:
            if forecasts[n]>forecasts[best]+1e-12: best=n
        choice=best if forecasts[best]>price+1e-12 else skip
        reason='price' if choice==skip else 'positive-margin'
        delivery=dict(version='paid-delivery.v1',retrieval=retrieval,candidates=candidates)
    if training:
        choice=min(names,key=lambda n:(sum(r['name']==n for r in rows),n))
        reason='training'
    choice,reason,contract=reference['decision'](w['at'],w['version'],forecasts,choice,reason,usable,past,mode)
    return choice,reason,forecasts,delivery,cond,contract


def new_metrics():
    return dict(windows=0,candidates=0,reads=0,cost=0.,alerts=0,net=0.,unlabelledReads=0,detectableWindows=0,
                missedDetectableWindows=0,brier={},reasoningMs=0.,actionMs=0.,gatewayWallMs=0.)


def add_score(m,stage,prediction,truth):
    a=m['brier'].setdefault(stage,{'n':0,'sumSquared':0.})
    a['n']+=1;a['sumSquared']+=(prediction-truth)**2


def audit(root,corpus,arm,*,mode=None,planner=plan,calibrated=False,decision_check=None):
    mode=mode or allocations[arm];metrics={};changes={};signatures={};all_attempts=set();seen=set()
    db=sqlite3.connect(':memory:');db.row_factory=sqlite3.Row
    try:
        db.deserialize(gzip.decompress((root/arm/'ledger.sqlite.gz').read_bytes()))
        acklist=[json.loads(line) for line in gzip.open(root/arm/'acks.jsonl.gz')]
        acks={(msg['provider'],msg['at']):msg for msg in acklist}
        assert len(acks)==len(acklist)
        for provider,windows in corpus['streams'].items():
            rows=[];past=[];cursor=0;detail=[];signature=[];sections={}
            for w in windows:
                if not w['candidates']: continue
                at=w['at'];phase='training' if at<=split else 'evaluation'
                m=sections.setdefault(phase,new_metrics())
                c,why,f,dv,cond,contract=planner(w,rows,past,mode,training=calibrated and at<=split)
                rec=db.execute('SELECT * FROM decisions WHERE tenant=? AND provider=? AND at=?',('replication',provider,at)).fetchone()
                d=json.loads(rec['receipt']);ctx=d['context'];rid=rec['id'];msg=acks[provider,at];ack=msg['ack']
                assert rid==d['id'] and rid not in seen and ack['digest']==sha(rec['receipt'].encode());seen.add(rid)
                assert d['nodeId']=='review1.'+domain['digest_key'](['replication',provider,at])
                assert (ctx['at'],ctx['upstream'],ctx['tenant'],ctx['provider'],ctx['evidenceCursor'])==(at,w['version'],'replication',provider,cursor)
                refs=[dict(name=n,version=v,digest=corpus['members'][n+'@'+v]['digest']) for n,v in w['candidates']]
                assert ctx['candidates']==refs and ctx['reason']==why and ctx['evaluation'] is (not calibrated or at>split) and ctx['price']==price
                assert d['policyVersion']=='transported-release-review.v2/range/credits.v1/'+mode and d['taskType']=='weekly-release-review'
                assert d['candidates']==[r['name'] for r in refs]+[skip]
                assert d['chosenModel']==ack['choice']==c and d['predictions']==f and ctx.get('delivery')==dv
                assert d['behaviorProbabilities']=={n:int(n==c) for n in d['candidates']}
                assert d['budget']==dict(tokens=0,cost=price,wallClockMs=None)
                reference['compare_contract'](ctx['allocation'],contract)
                if decision_check:
                    entry=decision_check(w,rows,past,d)
                    if entry is not None: detail.append(entry)
                g=db.execute('SELECT * FROM grants WHERE decision=?',(rid,)).fetchone()
                if arm=='learned' and at>split:
                    fixed=plan(w,rows,past,'delivery-prior')[0]
                    if fixed!=c: detail.append(dict(at=at,period=period(at),receipt=rid,full=c,fixedAtSameHistory=fixed))
                m['windows']+=1;m['reasoningMs']+=rec['elapsed'];m['gatewayWallMs']+=msg['wallMs']
                assert all(math.isfinite(t) and t>=0 for t in (rec['elapsed'],msg['wallMs']))
                found=0;opportunity=0
                for n,v in w['candidates']:
                    raw,target=label(corpus,provider,w,n)
                    hit=target['hit'];opportunity=max(opportunity,hit);m['candidates']+=1
                    groups=['all']+(['paid'] if c==n else [])
                    for group in groups:
                        if target['usable']: add_score(m,group+'/hitGivenUsable',cond[n],hit)
                        if dv:
                            add_score(m,group+'/retrieval',dv['retrieval']['probability'],1)
                            add_score(m,group+'/usableGivenRetrieved',dv['candidates'][n]['probability'],target['usable'])
                            add_score(m,group+'/realizedAlert',f[n],hit)
                    if n!=c: continue
                    assert g and g['bytes']==raw and g['failure'] is None and g['seq']>cursor and contract['available']>0
                    assert g['operation']=='op1.'+domain['digest_key'](['replication',d['nodeId'],'read/'+n+'@'+v])
                    assert g['attempt'].startswith('attempt.') and g['attempt'] not in all_attempts
                    assert math.isfinite(g['elapsed']) and g['elapsed']>=0
                    assert ack['declarationStatus']==target['status'] and ack['projection']=='recorded'
                    assert ack['evidenceKind']==('tool-completed' if target['usable'] else 'capability-failure')
                    all_attempts.add(g['attempt']);cursor=g['seq'];found=hit
                    m['reads']+=1;m['unlabelledReads']+=int(not target['usable']);m['cost']+=price
                    m['alerts']+=hit;m['net']+=hit-price;m['actionMs']+=g['elapsed']
                    rows.append(dict(id=rid,name=n,consumerVersion=v,upstream=w['version'],at=at,outcome=target))
                if c==skip: assert g is None and ack['evidenceKind']=='not-executed' and ack['declarationStatus'] is None
                m['detectableWindows']+=opportunity;m['missedDetectableWindows']+=int(opportunity and not found)
                past.append(dict(at=at,id=rid,version=w['version'],candidates=w['candidates'],choice=c,predictions=f))
                signature.append([at,c,cond,f,contract['available'],ack['declarationStatus'],
                                  None if not dv else [dv['retrieval']['probability'],{n:v['probability'] for n,v in dv['candidates'].items()}]])
            for m in sections.values():
                for v in m['brier'].values(): v['mean']=v['sumSquared']/v['n']
            metrics[provider]=sections;changes[provider]=detail;signatures[provider]=signature
        assert len(seen)==len(acks)==db.execute('SELECT count(*) FROM decisions').fetchone()[0]
        assert len(all_attempts)==db.execute('SELECT count(*) FROM grants').fetchone()[0]
    finally: db.close()
    return metrics,changes,signatures


def ablate(corpus,provider,control):
    rows=[];past=[];net=defaultdict(float);reads=defaultdict(int);alerts=defaultdict(int)
    for w in corpus['streams'][provider]:
        if not w['candidates']: continue
        at=w['at'];phase='training' if at<=split else 'evaluation'
        choice,_,f,_,_,_=plan(w,rows,past,'delivery',control)
        if control=='static': choice=skip
        if choice!=skip:
            _,target=label(corpus,provider,w,choice);reads[phase]+=1;alerts[phase]+=target['hit']
            net[phase]+=target['hit']-price
            rows.append(dict(id=str(at),name=choice,upstream=w['version'],at=at,outcome=target))
        past.append(dict(at=at,id=str(at),version=w['version'],choice=choice,predictions=f))
    return {s:dict(net=net[s],reads=reads[s],alerts=alerts[s]) for s in ('training','evaluation')}


def evaluate(root,panel):
    corpus=read_corpus(here if panel=='primary' else old)
    scores={};sigs={}
    for arm in allocations:
        scores[arm],changes,sigs[arm]=audit(root,corpus,arm)
        if arm=='learned': local=changes
    assert sigs['learned']==sigs['resumed']
    controls={};comparisons={}
    for p in corpus['streams']:
        controls[p]={a:ablate(corpus,p,a) for a in ('full','frozen','reset','shuffled','static')}
        for s,v in controls[p]['full'].items():
            assert all(scores['learned'][p][s][k]==n for k,n in v.items())
        ev=lambda arm:scores[arm][p]['evaluation']['net']
        life=lambda arm:sum(m['net'] for m in scores[arm][p].values())
        comparisons[p]=dict(vsBaseline=ev('learned')-ev('baseline'),vsFixedPrior=ev('learned')-ev('prior'),vsSkip=ev('learned'),
                            lifetimeVsBaseline=life('learned')-life('baseline'),lifetimeVsPrior=life('learned')-life('prior'),
                            changedPeriods=len({e['period'] for e in local[p]}))
    gate=all(v['vsBaseline']>0 and v['vsFixedPrior']>0 and v['vsSkip']>0 and min(v['lifetimeVsBaseline'],v['lifetimeVsPrior'])>=0
             for v in comparisons.values()) and sum(v['changedPeriods'] for v in comparisons.values())>=3
    return dict(panel=panel,scores=scores,controls=controls,localChanges=local,comparison=comparisons,passesGates=gate),sigs


if __name__=='__main__':
    if not __debug__: raise RuntimeError('assertions must be enabled')
    root=Path(sys.argv[1]) if len(sys.argv)>1 else here
    reports={p:evaluate(root/p,p)[0] for p in ('primary','development')}
    print(json.dumps(dict(reports=reports,promote=reports['primary']['passesGates']),indent=2))
