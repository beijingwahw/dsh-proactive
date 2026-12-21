"""Post hoc paid-label ablation of the registered fixed-time arm.
Same inputs and draws. This repeat is not an independent sample.
"""
import gzip
import json
import sys
from verify import HERE,load_cases,score,check,pair,aggregate


def audit(spec,case,prior):
    key=case['key']
    assert prior['key']==key
    runs={}
    rows={}
    for arm in ['first','omitted','passive']:
        name=key+'-'+arm+'.json.gz'
        with gzip.open(HERE/'repeat'/name) as stream:
            trace=json.load(stream)
        runs[arm]=trace
        rows[arm]=score(spec,case,arm,trace)
        if arm!='omitted':
            with gzip.open(HERE/'traces'/name) as stream:
                original=json.load(stream)
            # Every repeat creates fresh decision UUIDs. Match bijectively
            # by window and stage, then compare complete decision semantics.
            ids={}
            for left,right in zip(trace['receipts'],original['receipts'],strict=True):
                x=json.loads(left['admission'])+[json.loads(left['action'])]
                y=json.loads(right['admission'])+[json.loads(right['action'])]
                for a,b in zip(x,y,strict=True):
                    assert a['id'] not in ids and b['id'] not in ids.values()
                    ids[a['id']]=b['id']
            assert len(ids)==72
            def rename(obj):
                if isinstance(obj,dict):return {k:rename(v) for k,v in obj.items()}
                if isinstance(obj,list):return [rename(x) for x in obj]
                if isinstance(obj,str):return ids.get(obj,obj)
                return obj
            for left,right in zip(trace['receipts'],original['receipts'],strict=True):
                for part in ('admission','action'):
                    assert rename(json.loads(left[part]))==json.loads(right[part])
            assert trace['state']['config']==original['state']['config']
            for a,b in zip(trace['state']['records'],original['state']['records'],strict=True):
                assert a['observation']['files']==b['observation']['files']
                assert rename(json.loads(a['observation']['artifact']))==json.loads(b['observation']['artifact'])
                assert a['verdict']==b['verdict']
            for k in ['misses','choices','queries']:
                assert rows[arm][k]==prior['arms'][arm][k]
    mapping={'learned':'first','masked':'omitted','passive':'passive'}
    delta=pair({k:runs[v] for k,v in mapping.items()},{k:rows[v] for k,v in mapping.items()})
    if delta['readAt'] is not None:
        assert delta['readAt']==0
        assert delta['lift'][0]==0
        assert delta['delta']==sum(delta['lift'][1:])
    for i in range(8,24):
        blind,omitted=[runs[k]['state']['records'][i]['priorDecision'] for k in ['passive','omitted']]
        check(blind['predictions'],omitted['predictions'])
        for k in ['arms','tick','preferred']:
            check(blind['context']['temporalGoal'][k],omitted['context']['temporalGoal'][k])
    return dict(key=key,cohort=case['cohort'],block=case.get('block'),pairs=delta,arms=rows)


def evaluate():
    sp,cases,_=load_cases()
    first=json.loads((HERE/'scores.json').read_bytes())
    assert len(list((HERE/'repeat').glob('*')))==3*len(cases)
    data=[audit(sp,c,r) for c,r in zip(cases,first['paths'],strict=True)]
    groups={}
    for k in sorted(first['cohorts']):
        batch=[r for r in data if r['cohort']==k]
        arms={a:aggregate([r['arms'][a] for r in batch],'eval') for a in ['first','omitted','passive']}
        totals={n:sum(r['pairs'][n] for r in batch) for n in ('delta','nextHit','later','extra')}
        leave=[]
        if k.startswith('timeout-'):
            for b in range(5):
                leave.append(sum(r['arms']['first']['eval']['logicalNet']-r['arms']['passive']['eval']['logicalNet']
                    for r in batch if r['block']!=b))
        groups[k]=dict(arms=arms,**totals,leaveOutLogical=leave,
            netVsMasked=arms['first']['net']-arms['omitted']['net'],
            netVsPassive=arms['first']['net']-arms['passive']['net'])
    return dict(stage='Post hoc ablation, same draws, no additional independent data',paths=data,cohorts=groups)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    result=evaluate()
    out=HERE/'repeat.json'
    if sys.argv[1:]==['--record']:
        with out.open('x') as f:json.dump(result,f,indent=2,allow_nan=False)
    else:assert not sys.argv[1:] and json.loads(out.read_bytes())==result
    print({k:v['delta'] for k,v in result['cohorts'].items()})
