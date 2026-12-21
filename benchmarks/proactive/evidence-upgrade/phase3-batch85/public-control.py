"""Post-hoc information ablation. Feed only published revision identities and offer counts."""
import json
from pathlib import Path

from score import core, forecast, here, protocol, study


def public_weeks(folder, panel):
    # The study index includes bytes. Extract only decision-time public fields and publication times.
    load = lambda name: core.unpack(folder/'inputs'/(name+'.json.gz'))
    index = load(panel['provider']+'-index')
    times = sorted(core.instant(t) for version,(t,_,_) in index.items() if core.stable.fullmatch(version))
    rows = load(panel['id'])['rows']
    result = []
    for row, end in zip(rows,rows[1:]):
        ref = row['sources'][0]
        ident = core.encode([ref['name'],ref['version'],ref['integrity'],row['blobs'][0]])
        lo,hi = core.instant(row['cutoff']),core.instant(end['cutoff'])
        result.append((ident,sum(lo<t<=hi for t in times)))
    return result


def past(weeks,current_id):
    # The current public identity can close yesterday's revision even before today's offers arrive.
    runs=[]
    for i,(identity,count) in enumerate(weeks):
        if not runs or runs[-1][0]!=identity:
            runs.append((identity,i,[]))
        runs[-1][2].append(count)
    if not runs or runs[-1][0]!=current_id:
        runs.append((current_id,len(weeks),[]))
    context='unknown'
    completed=[]
    for identity,start,counts in runs[1:-1]:
        first=next((i for i,n in enumerate(counts) if n),None)
        completed.append(dict(id=identity,start=start,weeks=len(counts),first=first,context=context))
        # This public status corresponds to the original model's 'verified' bucket.
        # It asserts only that a publication arrived; it issues no goal or reward.
        context='quiet' if first is None else 'verified'
    return completed,context,runs[-1][2]


def ablate():
    original=study(here/'runs')
    source=here.parent/'phase3-batch83'
    old=json.loads((source/'protocol.json').read_bytes())
    prior=[]
    for p in old['panels']:
        weeks=public_weeks(source,p)
        completed,_,_=past(weeks[:-1],weeks[-1][0])
        prior.extend(completed[-8:])
    decisions, forecasts, cold, early = 0,0,0,0
    detail={}
    for p in protocol['panels']:
        weeks=public_weeks(here,p)
        detail[p['id']]={}
        for price in protocol['coldPremiums']:
            reference=core.unpack(here/'runs'/f"{p['id']}-{price}-transfer.json.gz")['records']
            cache=set()
            purchases=0
            cost=0
            for i,(identity,n) in enumerate(weeks):
                rows,ctx,counts=past(weeks[:i],identity)
                projected=None
                if not any(counts):
                    projected=forecast(prior,rows,ctx,len(counts),min(protocol['horizon'],len(weeks)-i),'transfer',price)
                    forecasts+=1
                d=reference[i]['advance']['decision']
                core.same_numbers(d['context']['forecast'],projected)
                buy=identity not in cache and purchases<protocol['readsPerPhase'] and projected and projected['wantRead']
                assert d['chosenModel']==('read' if buy else 'wait')
                decisions+=1
                if buy:
                    cache.add(identity)
                    purchases+=1
                    early+=1
                    cost+=protocol['readCost']
                for j in range(n):
                    action='reuse' if identity in cache else 'read' if purchases<protocol['readsPerPhase'] else 'missing'
                    assert reference[i]['offers'][j]['decision']['chosenModel']==action
                    decisions+=1
                    if action=='read':
                        cache.add(identity)
                        purchases+=1
                        cold+=1
                        cost+=protocol['readCost']+price
            assert cost==original['panels'][p['id']][str(price)]['arms']['transfer']['totalCost']
            detail[p['id']][str(price)]=cost
    return dict(design='post-hoc public-information shadow compared to independently verified transfer executions',
                sourceComplete=len(prior),decisionMatches=decisions,forecastMatches=forecasts,
                predictedEarly=early,predictedCold=cold,matchedCosts=detail)


if __name__=='__main__':
    result=ablate()
    dest=here/'public-control.json'
    if dest.exists():
        assert json.loads(dest.read_bytes())==result
    else:
        with dest.open('x',encoding='utf8',newline='\n') as out:
            out.write(json.dumps(result,indent=2)+'\n')
    print(result)
