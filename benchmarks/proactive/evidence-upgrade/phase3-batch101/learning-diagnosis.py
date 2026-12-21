"""Separate downstream changes induced by updating the outcome and delivery models."""
import gzip
import json
import sqlite3
import subprocess
from grade import here, read_corpus, label, split, skip, price
from credit import query


def simulate(data,provider,decisions,actor,target_live,delivery_live):
    paid=[]; past=[]; trace=[]; net=0.
    for w in data['streams'][provider]:
        if not w['candidates']: continue
        at=w['at'];d=decisions[at]
        targets=[r for r in paid if target_live or r['at']<=split]
        delivery=[r for r in paid if delivery_live or r['at']<=split]
        result=query(actor,w,targets,delivery,past)
        action=result['choice']
        if target_live and delivery_live:
            assert d['chosenModel']==action and d['predictions']==result['predictions'] and d['context']['delivery']==result['delivery']
        # Sub-branches only reference original receipts for a matching unmodified execution.
        rid=d['id'] if target_live and delivery_live else f'simulation.{int(target_live)}.{int(delivery_live)}.{at}'
        gain=0.;status=None;range_read=None
        if action!=skip:
            raw,y=label(data,provider,w,action);gain=y['hit']-price; status=y['status'];range_read=y['declaration']
            paid.append(dict(at=at,id=rid,name=action,upstream=w['version'],outcome=y))
        if at>split: net+=gain
        trace.append(dict(at=at,upstream=w['version'],offeredVersions=dict(w['candidates']),action=action,status=status,range=range_read,gain=gain,receipt=rid,
                          available=result['available'],predictions=result['predictions'],delivery=result['delivery']))
        past.append(dict(at=at,id=rid,version=w['version'],choice=action,predictions=result['predictions']))
    return dict(evaluationNet=net,trace=trace)


def stripped(row):
    return {k:v for k,v in row.items() if k!='delivery'} | {
        'factors':{name:[row['delivery']['retrieval']['probability'],c['probability'],c['conditionalHit']]
                   for name,c in row['delivery']['candidates'].items()}}


def check_scope(actor,data,provider,originals,misses):
    """Test one proposed applicability condition only on original decision prefixes."""
    probes={row['at']:row['verifiedByFrozen']['action'] for row in misses}
    paid=[];past=[];result=[]
    for w in data['streams'][provider]:
        if not w['candidates']: continue
        at=w['at'];original=originals[provider,at];action=original['chosenModel']
        versions=dict(w['candidates']);name=probes.get(at)
        if name:
            major=versions[name].split('.')[0]
            different=[r for r in paid if r['name']==name and r['consumerVersion'].split('.')[0]!=major]
            if different:
                other=different[-1]['consumerVersion']
                varied={**w,'candidates':[(n,other if n==name else v) for n,v in w['candidates']]}
                actual=query(actor,w,paid,paid,past)
                alternate=query(actor,varied,paid,paid,past)
                assert actual==alternate and actual['predictions']==original['predictions']
                kept=[r for r in paid if r not in different]
                scoped=query(actor,w,kept,paid,past)
                result.append(dict(at=at,receipt=original['id'],testedCandidate=name,actualVersion=versions[name],
                    substitutedVersion=other,actualForecast=actual['predictions'][name],substitutedForecast=alternate['predictions'][name],
                    actualChoice=actual['choice'],scopeFilteredForecast=scoped['predictions'][name],scopeFilteredChoice=scoped['choice'],
                    retainedTargetSources=[r['id'] for r in kept],removedTargetSources=[r['id'] for r in different],
                    equalCredit=actual['available']==scoped['available']))
        if action!=skip:
            _,y=label(data,provider,w,action)
            paid.append(dict(at=at,id=original['id'],name=action,upstream=w['version'],consumerVersion=versions[action],outcome=y))
        past.append(dict(at=at,id=original['id'],version=w['version'],choice=action,predictions=original['predictions']))
    return result


def evaluate(root):
    data=read_corpus(here);db=sqlite3.connect(':memory:')
    try:
        db.deserialize(gzip.decompress((root/'primary/learned/ledger.sqlite.gz').read_bytes()))
        originals={(p,at):json.loads(v) for p,at,v in db.execute('SELECT provider,at,receipt FROM decisions')}
    finally: db.close()
    report={}
    with subprocess.Popen(['node','--import','tsx',str(here/'actor.mjs')],cwd=here.parents[3],stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE,text=True,encoding='utf8') as actor:
        try:
            for p in data['streams']:
                series={};scores={}
                for name,t,d in [('full',True,True),('targetOnly',True,False),('deliveryOnly',False,True),('frozen',False,False)]:
                    s=simulate(data,p,{at:r for (n,at),r in originals.items() if n==p},actor,t,d)
                    series[name]=s['trace'];scores[name]=s['evaluationNet']
                first=None;pre=[];different=0;misses=[]
                for j,(a,b) in enumerate(zip(series['full'],series['frozen'],strict=True)):
                    if a['at']<=split: continue
                    if a['action']!=b['action']:
                        different+=1
                        if first is None:
                            first=dict(at=a['at'],paths={n:stripped(t[j]) for n,t in series.items()},
                                       paidBeforeFirstDifference=pre.copy())
                    if a['action']!=skip: pre.append(stripped(a))
                    if b['status']=='excluded' and a['status']!='excluded':
                        misses.append(dict(at=a['at'],verifiedByFrozen=stripped(b),full=stripped(a)))
                report[p]=dict(scores=scores,firstDivergence=first,changedHeldOutChoices=different,
                               frozenOnlyVerifiedHits=misses,retrospectiveScopeProbes=check_scope(actor,data,p,originals,misses),
                               learningInteraction=scores['full']-scores['targetOnly']-scores['deliveryOnly']+scores['frozen'])
        finally: actor.stdin.close()
        assert actor.wait(timeout=10)==0
    return report


if __name__=='__main__':
    if not __debug__: raise RuntimeError('assertions must be enabled')
    print(json.dumps(evaluate(here),indent=2))
