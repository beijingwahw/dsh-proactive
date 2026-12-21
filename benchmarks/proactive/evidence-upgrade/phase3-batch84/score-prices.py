"""Reconstruct decisions at the actual price and compare costs within every fixed panel."""
import argparse
import json
import math
from pathlib import Path
import sys

here=Path(__file__).resolve().parent
sys.path.insert(0,str(here.parent/'phase3-batch83'))
import score as study
core=study.core
spec=json.loads((here/'protocol.json').read_bytes())

def unit_cost(row,price):
    return row['early']+row['cold']*(1+price)

def evaluate(directory):
    observations={}
    core.binding=core.sha((here/'binding.json').read_bytes())
    for name,sha in json.loads((here/'binding.json').read_bytes()).items():
        assert core.sha((here/name).read_bytes())==sha,name
    expected=set()
    for batch in spec['sourceBatches']:
        folder=here.parent/('phase3-batch'+str(batch))
        core.here=folder
        for name,sha in json.loads((folder/'binding.json').read_bytes()).items():
            assert core.sha((folder/name).read_bytes())==sha,name
        panels=json.loads((folder/'protocol.json').read_bytes())['panels']
        for panel in panels:
            observations[panel['id']]={}
            frames=core.frames_for(panel)
            for price in spec['coldPremiums']:
                # The action scorer uses this price to reconstruct every original
                # delay forecast. Repricing the final action log would miss replanning.
                study.protocol['coldPremium']=price
                results={}
                for arm in spec['arms']:
                    name=f"{batch}-{panel['id']}-{price}-{arm}.json.gz"
                    expected.add(name)
                    run=core.unpack(directory/name)
                    assert run['price']==price and run['batch']==batch
                    actual=study.score(run,panel,arm,frames)
                    results[arm]={k:actual[k] for k in ('early','cold','yes','no','missing','offers','wrong','budgetPass','cpuMs','hostWallMs','bytes')}
                    results[arm]['total']=unit_cost(actual,price)
                    assert results[arm]['total']==actual['cost'][str(price)]
                    results[arm]['earlyWeeks']=[i for i,row in enumerate(run['records']) if i>=spec['train'] and row['advance']['decision']['chosenModel']=='read']
                ratios={a:r['total']-results['yield']['total'] for a,r in results.items() if a!='yield'}
                coverage=all(r['offers']>0 and r['yes']+r['no']==r['offers'] and r['missing']==r['wrong']==0 and r['budgetPass'] for r in results.values())
                observations[panel['id']][str(price)]=dict(batch=batch,arms=results,savings=ratios,complete=coverage,
                        verdict='insufficient' if not coverage else 'passed' if min(ratios.values())>0 else 'failed')
    assert expected=={f.name for f in directory.glob('*.json.gz')}
    summary={}
    for price in spec['coldPremiums']:
        cells=[v[str(price)] for v in observations.values()]
        totals={a:sum(c['arms'][a]['total'] for c in cells) for a in spec['arms']}
        summary[str(price)]=dict(totals=totals,passed=sum(c['verdict']=='passed' for c in cells),
            insufficient=sum(c['verdict']=='insufficient' for c in cells),failed=sum(c['verdict']=='failed' for c in cells))
    verdict=all(c['verdict']=='passed' for panel in observations.values() for c in panel.values())
    price_changes={}
    lo,hi=map(str,spec['coldPremiums'])
    for panel,cells in observations.items():
        weeks=lambda p:set(cells[p]['arms']['yield']['earlyWeeks'])
        price_changes[panel]=sorted(weeks(lo)^weeks(hi))
    return dict(binding=core.binding,classification=spec['classification'],observations=observations,summary=summary,
                yieldReadWeeksChangedByPrice=price_changes,gate=verdict)

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--runs',type=Path,default=here/'runs')
    parser.add_argument('--out',type=Path,default=here/'results.json')
    args=parser.parse_args()
    report=evaluate(args.runs)
    if args.out.exists():assert json.loads(args.out.read_bytes())==report
    else:
        with args.out.open('x',encoding='utf8',newline='\n') as stream:
            json.dump(report,stream,indent=2);stream.write('\n')
    print(json.dumps(report['summary']))
