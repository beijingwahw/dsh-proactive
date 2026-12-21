"""Reconstruct each forecast from completed intervals and grade original decision/goal receipts."""
import argparse
import base64
import copy
import json
import math
from pathlib import Path

from source import core, fit, groups, previous

here = Path(__file__).resolve().parent
protocol = json.loads((here/'protocol.json').read_bytes())
statics = {'prefetch','reactive'}


def forecast(source, complete, context, age, horizon, arm, premium):
    # Independently enumerate the posterior as weighted averages of binary outcomes.
    outcomes = list(complete)
    if arm == 'shuffled':
        for j in range(0,len(outcomes)-3,4):
            outcomes[j:j+4] = reversed(outcomes[j:j+4])
    selected = list(zip(complete,outcomes))[-12:] if arm not in {'frozen','reset'} else []
    base = [(p,p) for p in source] if arm not in {'local','reset'} else []
    def update(rows, span, prior):
        cases = [(slot['context'], int(out['first'] is not None and out['first'] < age+span))
                 for slot,out in rows if out['weeks'] > age and (out['first'] is None or out['first'] >= age)]
        pool = (sum(value for _,value in cases) + 2*prior)/(len(cases)+2)
        matches = [value for ctx,value in cases if ctx == context]
        return (sum(matches) + 2*pool)/(len(matches)+2)
    def prob(span):
        return update(selected,span,update(base,span,0.5))
    demand = prob(horizon)
    wait = (protocol['readCost']+premium)*demand
    return dict(context=context, oneWeek=prob(1), demandWithin=demand, readCost=protocol['readCost'], waitCost=wait,
                wantRead=age==0 and wait>protocol['readCost']+1e-12,
                evidence=[[s['id'],o['id']] for s,o in base+selected])


def score(run, panel, frames, paths, arm, price):
    assert run['price'] == price
    labels = previous.observed(frames,run['records'])
    used = 0
    def reference(frames,i,arm,horizon):
        nonlocal used
        if arm in statics or not frames[i]['risk']:
            return None
        closed, context = groups(frames, labels, i)
        p = forecast(paths,closed,context,frames[i]['age'],horizon,arm,price)
        used += len(p['evidence'])
        return p
    m = core.evaluate(run,panel,arm,frames,reference,protocol['version'])
    assert run.get('modelUpdates',0)==used
    wall = run['hostWallMs']
    assert math.isfinite(wall) and wall>=m['wallMs']
    m.update(pathInclusions=used,hostWallMs=wall,budgetPass=used<=6000 and m['cpuMs']<=5000 and wall<=60000)
    m['totalCost']=m['reads']+price*m['cold']
    assert m['totalCost']==m['cost'][str(price)]
    return m


def tamper_checks(run, check):
    for fault in ('forecast','receipt-probability','rehash-verdict','source'):
        modified = copy.deepcopy(run)
        record = modified['records'][0]['advance']['decision']
        if fault == 'forecast':
            record['context']['forecast']['demandWithin'] = 0.123456
            record['predictions'] = {k:0.123456 for k in record['predictions']}
        elif fault == 'receipt-probability':
            record['behaviorProbabilities'] = {k:0.5 for k in record['candidates']}
        elif fault == 'source':
            record['context']['forecast']['evidence'][0][1] = 'future'
        else:
            step = next(s for w in modified['records'] for s in w['offers'] if s['goal'])
            artifact = json.loads(base64.b64decode(step['goal']['base64']))
            artifact['allowed'] = not artifact['allowed']
            raw = core.encode(artifact).encode()
            step['goal'] = dict(base64=base64.b64encode(raw).decode(), digest=core.sha(raw))
        try:
            check(modified)
        except AssertionError:
            continue
        raise AssertionError('scorer accepted '+fault)


def study(directory):
    paths = fit()
    assert paths == json.loads((here/'source.json').read_bytes())
    core.here, core.protocol = here, protocol
    for file,digest in json.loads((here/'binding.json').read_bytes()).items():
        assert core.sha((here/file).read_bytes()) == digest,file
    core.binding = core.sha((here/'binding.json').read_bytes())
    panels, required = {}, set()
    checked = False
    for panel in protocol['panels']:
        name = panel['id']
        frames = core.frames_for(panel)
        panels[name] = {}
        for price in protocol['coldPremiums']:
            results, traces = {}, {}
            for arm in protocol['arms']:
                file = f'{name}-{price}-{arm}.json.gz'
                required.add(file)
                run = core.unpack(directory/file)
                check = lambda r: score(r,panel,frames,paths['paths'],arm,price)
                m = check(run)
                results[arm] = {k:m[k] for k in ('offers','yes','no','missing','absentDeclaration','unsupportedRange',
                    'reads','early','cold','totalCost','unusedEarly','bytes','oneWeekCount','oneWeekBrier','horizonBrier',
                    'pathInclusions','cpuMs','hostWallMs','budgetPass')}
                if not checked and arm=='transfer' and m['yes']+m['no']>0:
                    tamper_checks(run,check)
                    checked = True
                traces[arm] = [week['advance']['decision']['chosenModel'] for week in run['records']]
            active = results['transfer']
            outcomes = {(v['offers'],v['yes'],v['no'],v['missing']) for v in results.values()}
            assert len(outcomes)==1
            differences = {arm:[frames[i]['week'] for i,(a,b) in enumerate(zip(traces['transfer'],trace)) if a!=b]
                           for arm,trace in traces.items() if arm!='transfer'}
            eligible = active['offers']>0
            passes = eligible and all(v['missing']==0 and v['budgetPass'] for v in results.values()) and all(
                active['totalCost'] < v['totalCost'] for arm,v in results.items() if arm!='transfer')
            panels[name][str(price)] = dict(arms=results,advanceDifferences=differences,eligible=eligible,gate=passes)
    assert required == {p.name for p in directory.glob('*.json.gz')} and checked
    return dict(protocol=core.sha((here/'protocol.json').read_bytes()),binding=core.binding,panels=panels,
                accepted=sum(x['gate'] for panel in panels.values() for x in panel.values()),
                informative=sum(x['eligible'] for panel in panels.values() for x in panel.values()),
                tamperRejected=['forecast','receipt-probability','rehash-verdict','source'])


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--runs',type=Path,default=here/'runs')
    parser.add_argument('--out',type=Path,default=here/'results.json')
    args=parser.parse_args()
    result=study(args.runs)
    raw=(json.dumps(result,indent=2,ensure_ascii=False)+'\n').encode()
    if args.out.exists():
        assert args.out.read_bytes()==raw
    else:
        with args.out.open('xb') as out: out.write(raw)
    print('policy gate:',result['accepted'],'/',result['informative'],'panel-price cells')
