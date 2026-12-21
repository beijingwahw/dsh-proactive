"""Applied to the original decision receipts by the staged independent scorer."""
import json
from pathlib import Path
import sys
from score import decode, protocol, study, unpack


def receipts(raw):
    ordinals={};trace=[];training=[]
    for i,item in enumerate(raw['records']):
        row=json.loads(decode(item['raw']))
        d=row['decision'];key=d.pop('id');ctx=d['context']
        def align(refs):return [(ordinals[s],ordinals[o]) for s,o in refs]
        ctx['globalOrigins']=align(ctx['globalOrigins'])
        ctx['localOrigins']={n:align(refs) for n,refs in ctx['localOrigins'].items()}
        goal=json.loads(decode(item['goal'])) if item['goal'] else None
        if goal:
            del goal['sourceDecision'],goal['attempt']
        entry=(d,goal,row['manifest'],row['outcome']['kind'],row['settled']['outcome'])
        trace.append(entry)
        if not ctx['window']['evaluation']:
            training.append((d['nodeId'],d['chosenModel'],row['manifest'],goal['status']))
        ordinals[key]=i
    return trace,training,set(ordinals)


def evaluate(directory,repeat=None):
    result=study(directory)
    if repeat:
        second=study(repeat)
        count=pairs=0
    summary={}
    for provider,cells in result['cells'].items():
        summary[provider]={}
        for price,cell in cells.items():
            arms=cell['arms'];metrics={name:v['evaluation']['net'] for name,v in arms.items()}
            anchors=['always','never','erased','pooled-frequency']
            eligible=cell['coverage'] and all(a['budgetPass'] for a in arms.values())
            conditional=eligible and all(metrics['frequency']>metrics[a] for a in anchors)
            adaptive=['probe','myopic','forced','frozen','reset','shuffled']
            summary[provider][price]=dict(coverage=cell['coverage'],budgets=all(a['budgetPass'] for a in arms.values()),
                frequencyAgainstAnchors=conditional,frequencySuperior=conditional and all(metrics['frequency']>metrics[a] for a in adaptive),
                probeGate=cell['gate'],net=metrics)
            common=None
            for name in arms:
                f=f'{provider}-{price}-{name}.json.gz'
                primary=unpack(directory/f)
                a,train,ids=receipts(primary)
                if common is None:common=train
                else:assert train==common
                if repeat:
                    other=unpack(repeat/f)
                    b,_,ids2=receipts(other)
                    assert primary['resumed'] and not other['resumed'] and ids.isdisjoint(ids2)
                    assert a==b and second['cells'][provider][price]['arms'][name]['budgetPass']
                    count+=len(a);pairs+=1
    if repeat:return dict(matchedDecisions=count,independentTrialPairs=pairs,
        matches='Complete candidate sets, predictions, propensities, policy, budget, aligned historical origins, paid content and independently scored verdicts.')
    result['summary']=summary
    return result


if __name__=='__main__':print(json.dumps(evaluate(*[Path(s) for s in sys.argv[1:]])))
