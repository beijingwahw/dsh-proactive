"""Independent estimator and fixed-calendar grader. Labels only enter after each chosen purchase."""
from collections import defaultdict
import json
from pathlib import Path
import re
import sys

here=Path(__file__).resolve().parent
previous=here.parent/'phase3-batch101'
sys.path.insert(0,str(previous))
import grade as base

designs={'priced':('delivery',False),'scope':('delivery-major',False),'rotation':('delivery',True),
         'rotation-scope':('delivery-major',True),'resumed':('delivery-major',True)}


def line(version):
    return version.split('.')[0] if isinstance(version,str) and re.fullmatch(r'(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)',version) else None


def reconstruct(w,visible):
    facts=[r for r in visible if r['outcome']['usable']]
    lines=defaultdict(list)
    for r in facts:
        major=line(r.get('consumerVersion'))
        if major is not None: lines[r['name'],major].append(r)
    hits=[1,2];totals=[3,3]
    for sequence in lines.values():
        for source,following in zip(sequence,sequence[1:]):
            x=int(base.domain['classify'](source['outcome']['declaration'],following['upstream'])=='excluded')
            hits[x]+=following['outcome']['hit'];totals[x]+=1
    pool=sum(r['outcome']['hit'] for r in facts)
    forecasts={base.skip:0};sources={}
    for name,v in w['candidates']:
        seq=lines.get((name,line(v)),[])
        sources[name]=seq[-1]['id'] if seq else None
        if seq:
            x=int(base.domain['classify'](seq[-1]['outcome']['declaration'],w['version'])=='excluded')
            forecasts[name]=hits[x]/totals[x]
        else: forecasts[name]=(1+pool)/(2+len(facts))
    return forecasts,dict(kind='consumer-major.v1',pooledLabels=len(facts),pooledHits=pool,sources=sources,calibration=dict(hits=hits,totals=totals))


def plan(w,rows,past,mode,control='full',training=False):
    model=(lambda w,visible:reconstruct(w,visible)[0]) if mode=='delivery-major' else None
    return base.plan(w,rows,past,mode,control,target_model=model,training=training)


def check_scope(w,rows,past,d):
    if d['context'].get('scope') is None:
        assert 'delivery-major' not in d['policyVersion']
        return
    _,scope=reconstruct(w,rows)
    assert d['context']['scope']==scope, 'scope does not match the verified purchase prefix'
    if w['at']<=base.split: return
    ordinary=plan(w,rows,past,'delivery')
    usable=[r for r in rows if r['outcome']['usable']]
    candidates={}
    for n,v in w['candidates']:
        paid=[r for r in usable if r['name']==n]
        represented=sorted({line(r['consumerVersion']) for r in paid})
        candidates[n]=dict(offered=v,source=scope['sources'][n],unscopedSource=paid[-1]['id'] if paid else None,
                           paidMajors=represented,conflict=bool(paid and line(paid[-1]['consumerVersion'])!=line(v)))
    changed=ordinary[0]!=d['chosenModel']
    unequal=[n for n,v in w['candidates'] if abs(ordinary[2][n]-d['predictions'][n])>1e-12]
    return dict(at=w['at'],period=base.period(w['at']),receipt=d['id'],chosen=d['chosenModel'],unscoped=ordinary[0],
                changed=changed,changedForecasts=unequal,context=candidates,
                supportedChange=changed and any(n in unequal and len(candidates[n]['paidMajors'])>=2 for n in {ordinary[0],d['chosenModel']} if n!=base.skip))


def controls(data,p,arm,control):
    records=[];past=[];metrics=defaultdict(lambda:dict(net=0.,reads=0,alerts=0));trajectory=[]
    mode,rotate=designs[arm]
    for w in data['streams'][p]:
        if not w['candidates']: continue
        at=w['at']; section='training' if at<=base.split else 'evaluation';m=metrics[section]
        choice,_,f,_,_,contract=plan(w,records,past,mode,control,rotate and at<=base.split)
        if control=='static': choice=base.skip
        rid='sim.'+str(at)
        status=None
        if choice!=base.skip:
            raw,y=base.label(data,p,w,choice);status=y['status']
            m['reads']+=1;m['alerts']+=y['hit'];m['net']+=y['hit']-base.price
            records.append(dict(id=rid,at=at,name=choice,consumerVersion=dict(w['candidates'])[choice],upstream=w['version'],outcome=y))
        trajectory.append([at,choice,f,contract['available'],status])
        past.append(dict(id=rid,version=w['version'],at=at,choice=choice,predictions=f))
    return dict(metrics),trajectory


def evaluate(root,panel):
    data=base.read_corpus(here if panel=='primary' else previous)
    scores={};events={};signatures={}
    for arm,(mode,rotation) in designs.items():
        scores[arm],events[arm],signatures[arm]=base.audit(root,data,arm,mode=mode,planner=plan,
            calibrated=rotation,decision_check=check_scope)
    assert signatures['resumed']==signatures['rotation-scope']
    comparison={};ablations={};support={}
    for p in data['streams']:
        ablations[p]={}
        for c in ('full','frozen','reset','shuffled','static'):
            metrics,trajectory=controls(data,p,'rotation-scope',c);ablations[p][c]=metrics
            if c=='full':
                rowset=signatures['rotation-scope'][p]
                assert trajectory==[[r[0],r[1],r[3],r[4],r[5]] for r in rowset]
                assert all(v==scores['rotation-scope'][p][s][k] for s,m in metrics.items() for k,v in m.items())
        ev=lambda arm:scores[arm][p]['evaluation']['net']
        life=lambda arm:sum(m['net'] for m in scores[arm][p].values())
        rows=events['rotation-scope'][p]
        support[p]=dict(windows=len(rows),withConflictingLatest=sum(any(c['conflict'] for c in r['context'].values()) for r in rows),
            withMultiplePaidLines=sum(any(len(c['paidMajors'])>=2 for c in r['context'].values()) for r in rows),
            differentForecast=sum(bool(r['changedForecasts']) for r in rows),differentAction=sum(r['changed'] for r in rows),
            supportedPeriods=len({r['period'] for r in rows if r['supportedChange']}))
        comparison[p]=dict(primaryGain=ev('rotation-scope')-ev('rotation'),lifetimeGain=life('rotation-scope')-life('rotation'),
            vsStatic=ev('rotation-scope'),scopeWithoutRotation=ev('scope')-ev('priced'),
            rotationWithinScope=ev('rotation-scope')-ev('scope'),lifetimeRotationWithinScope=life('rotation-scope')-life('scope'))
    promote=all(m['primaryGain']>0 and m['lifetimeGain']>=0 and m['vsStatic']>0 for m in comparison.values()) and sum(m['supportedPeriods'] for m in support.values())>=3
    return dict(scores=scores,controls=ablations,comparison=comparison,support=support,passesGates=promote),events,signatures


if __name__=='__main__':
    if not __debug__: raise RuntimeError('assertions must be enabled')
    panels=sys.argv[1:] or ['primary','development']
    print(json.dumps({p:evaluate(here/p,p)[0] for p in panels},indent=2))
