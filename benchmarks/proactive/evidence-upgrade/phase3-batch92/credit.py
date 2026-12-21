"""Exploratory leave-one-receipt-out comparison. Stop at the first changed action on each path."""
import argparse
import copy
import json
from pathlib import Path
import subprocess
import sys
import tempfile

from harness import here, repo, stage


def check(staged):
    sys.path.insert(0, str(staged))
    from analysis import evaluate, price, receipt
    from score import decode, label, plan, protocol, unpack

    runs=here/'runs'
    evaluated=evaluate(runs,here/'training')
    assert evaluated==json.loads((here/'results.json').read_bytes())
    report={}
    for provider in protocol['streams']:
        witnesses={}
        rows=[]
        for arm in protocol['arms']:
            run=unpack(runs/f'{provider}-{price}-{arm}.json.gz')
            for item in run['records']:
                r=receipt(item)
                d=r['decision']
                w=d['context']['window']
                verified=json.loads(decode(item['goal'])) if item['goal'] else None
                result=None
                if verified is not None:
                    assert verified['sourceDecision']==d['id']
                    n=d['chosenModel']
                    hit=int(verified['status']=='excluded')
                    result=dict(id=d['id'],name=n,upstream=w['version'],declaration=verified['range'],hit=hit,eval=w['evaluation'])
                    assert int(label(result['declaration'],w['version'])=='excluded')==hit
                    ref=(w['index'],n)
                    witness=dict(decision=d['id'],attempt=verified['attempt'],operation=verified['operation'],
                                 status=verified['status'],net=hit-price)
                    if ref in witnesses:
                        assert all(witnesses[ref][k]==witness[k] for k in ('operation','status','net'))
                    else:
                        witnesses[ref]=witness
                if arm=='range':
                    rows.append((w,d,result))
        prior=[]
        events=[]
        for k,(trigger,decision,observed) in enumerate(rows):
            if observed and trigger['evaluation']:
                # Both views keep the charged operation; only labelled facts can enter the fit.
                # Purchase counts affect the common training rotation only, never a test choice.
                signal=copy.copy(prior)
                visible=[*prior,observed]
                first=None
                for w,d,later in rows[k+1:]:
                    actual=d['chosenModel']
                    model=plan(w,visible,'range',price,0)
                    assert (model[0],model[2])==(actual,d['predictions'])
                    counter=plan(w,signal,'range',price,0)
                    alt=counter[0]
                    if actual!=alt:
                        def value(name):
                            if name=='@skip':return dict(status='not-executed',net=0)
                            return witnesses.get((w['index'],name))
                        v,m=value(actual),value(alt)
                        assert v is not None
                        first=dict(index=w['index'],at=w['at'],elapsedWeeks=w['index']-trigger['index'],
                                   factualDecision=d['id'],visibleChoice=actual,maskedChoice=alt,
                                   visiblePredictions=model[2],maskedPredictions=counter[2],
                                   visibleValue=v,maskedValue=m,delta=v['net']-m['net'] if m else None)
                        break
                    if later:
                        visible.append(later)
                        signal.append(later)
                events.append(dict(index=trigger['index'],at=trigger['at'],triggerDecision=decision['id'],
                                   triggerOperation=witnesses[trigger['index'],observed['name']]['operation'],
                                   consumer=observed['name'],hit=observed['hit'],firstDifference=first))
            if observed:
                prior.append(observed)
        changes=[e['firstDifference'] for e in events if e['firstDifference']]
        report[provider]=dict(testAcquisitions=len(events),firstDifferences=len(changes),
                              identified=sum(c['delta'] is not None for c in changes),
                              positive=sum(c['delta'] is not None and c['delta']>0 for c in changes),
                              negative=sum(c['delta'] is not None and c['delta']<0 for c in changes),
                              zero=sum(c['delta']==0 for c in changes),events=events)
    return report


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--write',action='store_true')
    args=parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='transport-credit-',dir=repo/'.verifier-tmp') as work:
        staged=stage(Path(work))
        subprocess.run(['node','--import','tsx','run.mjs','--bind'],cwd=staged,check=True)
        assert (staged/'binding.json').read_bytes()==(here/'binding.json').read_bytes()
        report=check(staged)
    path=here/'credit.json'
    if args.write:
        with path.open('x',encoding='utf8',newline='\n') as f:f.write(json.dumps(report,indent=2)+'\n')
    else:
        assert json.loads(path.read_bytes())==report
    for provider,values in report.items():
        print(provider,{k:v for k,v in values.items() if k!='events'})
