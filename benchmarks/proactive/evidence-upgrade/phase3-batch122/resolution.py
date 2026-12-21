"""Post-hoc numerical sensitivity only. No held-out fitting."""
import gzip
import json
import sys

import margin
from verify import HERE,load_cases,score


def run():
    spec,cases,_=load_cases()
    rows=[]
    for c in cases:
        file=HERE/'traces'/(c['key']+'-long.json.gz')
        with gzip.open(file) as f:t=json.load(f)
        score(spec,c,'long',t)
        for i,r in enumerate(t['state']['records'][8:],8):
            d=r['information']['decision']
            plan=d['context'].get('temporalPlan')
            if not plan:continue
            z=r['priorDecision']['context']['temporalGoal']['posterior']
            rows.append(dict(decision=d['id'],posterior=z,h=24-i,
                saved=[d['context']['predictedGain']['inspect:s'+str(j)] for j in range(2)]))
    assert len(rows)==480
    report={}
    for intervals in (32,128):
        margin.cell.cache_clear()
        margin.future.cache_clear()
        margin.N=intervals
        residual=0.
        peak=-1.
        changed=0
        for r in rows:
            g=[10.5*y-.4 for y in margin.future(tuple(r['posterior']),r['h'])]
            peak=max(peak,max(g))
            residual=max(residual,max(abs(x-y) for x,y in zip(g,r['saved'])))
            changed+=int((max(g)>1e-12)!=(max(r['saved'])>1e-12))
        report[str(intervals)]=dict(maxDifference=residual,maxOffer=peak,changedPurchase=changed)
    return dict(conditionalOnly=True,quotes=len(rows),savedIntervals=64,checks=report)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    result=run()
    file=HERE/'resolution.json'
    if sys.argv[1:]==['--record']:
        with file.open('x') as f:json.dump(result,f,indent=2,allow_nan=False)
    else:assert not sys.argv[1:] and json.loads(file.read_bytes())==result
    print(result)
