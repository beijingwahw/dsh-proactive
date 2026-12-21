"""Post hoc direction check, swapping both physical file columns and
holding every draw fixed. No additional independent dates."""
from concurrent.futures import ProcessPoolExecutor
import gzip
import json
import sys
from verify import HERE,load_cases,score,aggregate,GRID


def grade(arg):
    spec,c,orig=arg
    assert orig['key']==c['key']
    flipped={**c,'values':[v[::-1] for v in c['values']]}
    arms={}
    for k in ['guard','passive','reset']:
        with gzip.open(HERE/'mirror'/(c['key']+'-'+k+'.json.gz')) as f:
            x=json.load(f)
        assert x['transform']=='swap-columns.v1'
        arms[k]=score(spec,flipped,k,x)
    order=[int(u>=19*GRID//20) for _,u in c['draws'][8:]]
    assert arms['reset']['choices']==orig['arms']['reset']['choices']==order
    assert arms['guard']['eval']['hits']>=arms['passive']['eval']['hits']
    assert orig['arms']['reset']['eval']['hits']+arms['reset']['eval']['hits']==sum(
        int(0<=v<=1000) for row in c['values'][8:] for v in row)
    return dict(key=c['key'],cohort=c['cohort'],block=c['block'],arms=arms)


def run():
    sp,cases,_=load_cases()
    scored=json.loads((HERE/'scores.json').read_bytes())
    assert len(list((HERE/'mirror').glob('*')))==135
    with ProcessPoolExecutor(max_workers=3) as pool:
        data=list(pool.map(grade,[(sp,c,r) for c,r in zip(cases[:45],scored['paths'][:45],strict=True)]))
    groups={}
    for k in sorted({p['cohort'] for p in data}):
        subset=[p for p in data if p['cohort']==k]
        arms={}
        for a in ['guard','passive','reset']:
            stats=aggregate([p['arms'][a] for p in subset],'eval')
            orig=scored['cohorts'][k]['arms'][a]
            arms[a]=dict(mirror=stats,originalHits=orig['hits'],averagedHits=(stats['hits']+orig['hits'])/2,
                         averagedNet=(stats['net']+orig['net'])/2)
        groups[k]=arms
    return dict(scope='Post hoc file permutation. Both orders on same dates. No additional independent data.',
                cohorts=groups,paths=data)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    result=run()
    out=HERE/'mirror.json'
    if sys.argv[1:]==['--record']:
        with out.open('x') as f:json.dump(result,f,indent=2,allow_nan=False)
    else:assert not sys.argv[1:] and json.loads(out.read_bytes())==result
    for group,a in result['cohorts'].items():print(group,{k:v['averagedHits'] for k,v in a.items()})
