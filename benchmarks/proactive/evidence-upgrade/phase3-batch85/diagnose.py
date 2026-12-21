"""Post-hoc paired localization. Score all evidence before assigning observed cost differences."""
import argparse
import json
from pathlib import Path

from score import core, here, protocol, study


def diagnose(directory):
    result = study(directory)
    output = {}
    for panel in protocol['panels']:
        name = panel['id']
        frames = core.frames_for(panel)
        starts = [i for i,f in enumerate(frames) if f['age']==0]
        spans = list(zip(starts,starts[1:]+[len(frames)]))
        demand = [any(f['events'] for f in frames[a:b]) for a,b in spans]
        group = dict(revisions=len(spans),withDemand=sum(demand),
                     completed=len(spans[1:-1]),completedWithDemand=sum(demand[1:-1]),prices={})
        for price in protocol['coldPremiums']:
            costs, policies = {}, {}
            for arm in ('transfer','local'):
                rows = core.unpack(directory/f'{name}-{price}-{arm}.json.gz')['records']
                policies[arm] = [rows[a]['advance']['decision'] for a,b in spans]
                costs[arm] = []
                for a,b in spans:
                    early=sum('readBytes' in r['advance'] for r in rows[a:b])
                    cold=sum('readBytes' in s for r in rows[a:b] for s in r['offers'])
                    assert early+cold<=1
                    costs[arm].append(early+(1+price)*cold)
                assert sum(costs[arm])==result['panels'][name][str(price)]['arms'][arm]['totalCost']
            changes=[]
            for j,(a,b) in enumerate(spans):
                t,l = (policies[arm][j] for arm in ('transfer','local'))
                if t['chosenModel']==l['chosenModel']:
                    assert costs['transfer'][j]==costs['local'][j]
                    continue
                changes.append(dict(week=frames[a]['week'],version=frames[a]['ref']['version'],weeks=b-a,
                                    realizedDemand=demand[j],transfer=t['chosenModel'],local=l['chosenModel'],
                                    transferForecast=t['context']['forecast']['demandWithin'],
                                    localForecast=l['context']['forecast']['demandWithin'],
                                    costDelta=costs['transfer'][j]-costs['local'][j]))
            assert sum(x['costDelta'] for x in changes)==sum(costs['transfer'])-sum(costs['local'])
            group['prices'][str(price)]=dict(contrastingRevisions=changes,
                                             pairedCostDelta=sum(x['costDelta'] for x in changes))
        output[name]=group
    return dict(analysis='post-hoc, no policy changes',panels=output)


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--runs',type=Path,default=here/'runs')
    parser.add_argument('--out',type=Path,default=here/'diagnosis.json')
    args=parser.parse_args()
    doc=diagnose(args.runs)
    if args.out.exists():
        assert json.loads(args.out.read_bytes())==doc
    else:
        with args.out.open('x',encoding='utf-8',newline='\n') as stream:
            stream.write(json.dumps(doc,indent=2)+'\n')
    for name,g in doc['panels'].items():
        print(name,g['completedWithDemand'],'/',g['completed'],
              [(p,v['pairedCostDelta']) for p,v in g['prices'].items()])
