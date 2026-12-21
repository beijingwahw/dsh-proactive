"""Partial identification from the fixed-prior log alone; no unchosen manifest is opened."""
import gzip
import json
import math
import sqlite3
from collections import Counter
from grade import here,domain,period,plan,price,skip,split,sha


def evaluate_provider(records,grants,*,target_plan=None):
    past=[];rows=[];credits=Counter();known=0.;first=None;matched=0;eval_matched=0
    for d in records:
        ctx=d['context'];at=ctx['at'];action=d['chosenModel'];p=ctx['provider']
        w=dict(at=at,version=ctx['upstream'],candidates=[(r['name'],r['version']) for r in ctx['candidates']])
        target,_,f,_,_,_=(target_plan(w,rows,past) if target_plan else plan(w,rows,past,'delivery'))
        probabilities=d.get('behaviorProbabilities')
        if not isinstance(probabilities,dict) or set(probabilities)!=set(d['candidates']) or any(
                type(v) not in (int,float) or not math.isfinite(v) or not 0<=v<=1 for v in probabilities.values()):
            first=dict(reason='unknown-propensity',at=at,action=target);break
        if probabilities!={n:int(n==action) for n in d['candidates']}:
            first=dict(reason='outside-deterministic-study-design',at=at,action=target);break
        if probabilities[target]==0:
            first=dict(reason='target-action-has-zero-support',at=at,action=target,logged=action);break
        matched+=1;eval_matched+=int(at>split)
        if action!=skip:
            raw=grants[d['id']]
            ref=next(r for r in ctx['candidates'] if r['name']==action)
            if raw is None: y=dict(retrieved=False,usable=False,hit=0,declaration=None)
            else:
                assert sha(raw)==ref['digest']
                doc=json.loads(raw);assert (doc['name'],doc['version'])==(action,ref['version'])
                decl=doc.get('dependencies',{}).get(p);status=domain['classify'](decl,ctx['upstream'])
                y=dict(retrieved=True,usable=status!='unsupported',hit=int(status=='excluded'),declaration=decl)
            rows.append(dict(id=d['id'],at=at,name=action,consumerVersion=ref['version'],upstream=w['version'],outcome=y))
            credits[period(at)]+=1
            if at>split: known+=y['hit']-price
        past.append(dict(id=d['id'],at=at,version=w['version'],candidates=w['candidates'],choice=target,predictions=f))
    # The study calendar is exogenous. Every unknown paid return lies in [-.25,.75].
    remaining=Counter(period(d['context']['at']) for d in records[matched:] if d['context']['at']>split)
    slots=sum(min(n,max(0,2-credits[t])) for t,n in remaining.items())
    # Matched prefix ratios are 1. This single stream supplies at most one weighted trajectory at any horizon.
    return dict(firstUnsupported=first,matchedPrefix=matched,matchedEvaluation=eval_matched,
                knownEvaluationNet=known,unidentifiedMaxPurchases=slots,
                realizedEvaluationBounds=[known-price*slots,known+(1-price)*slots],
                terminalWeight=(1 if first is None else 0 if first['reason']=='target-action-has-zero-support' else None),
                exactLoggedEvaluationNet=None if first else known)


def evaluate(root,*,arm='prior',target_plan=None,behavior='delivery-prior',target='delivery'):
    with sqlite3.connect(':memory:') as db:
        db.deserialize(gzip.decompress((root/arm/'ledger.sqlite.gz').read_bytes()))
        grants=dict(db.execute('SELECT decision,bytes FROM grants'))
        providers=[r[0] for r in db.execute('SELECT DISTINCT provider FROM decisions ORDER BY provider')]
        reports={p:evaluate_provider([json.loads(raw) for raw, in db.execute(
            'SELECT receipt FROM decisions WHERE provider=? ORDER BY at',(p,))],grants,target_plan=target_plan) for p in providers}
    weights=[r['terminalWeight'] for r in reports.values()]
    sumsq=sum(w*w for w in weights) if None not in weights else None
    return dict(behavior=behavior,target=target,streams=reports,terminalWeights=weights,
        terminalESS=sum(weights)**2/sumsq if sumsq else None,
        allStreamNet=sum(r['exactLoggedEvaluationNet'] for r in reports.values()) if all(w==1 for w in weights) else None)


if __name__=='__main__':
    if not __debug__: raise RuntimeError('assertions must be enabled')
    print(json.dumps({panel:evaluate(here/panel) for panel in ('primary','development')},indent=2))
