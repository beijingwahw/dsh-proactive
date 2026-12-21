"""Accept new receipt identities only after independently scoring both executions."""
import argparse
import base64
import json
from pathlib import Path

from score import core, here, protocol, study


def payload(step):
    d = step['decision']
    context = dict(d['context'])
    context['priorRead'] = context['priorRead'] is not None
    choice = {k:v for k,v in d.items() if k not in ('id','context')}
    choice['context'] = context
    fact = step.get('fact')
    goal = step.get('goal')
    verdict = json.loads(base64.b64decode(goal['base64'],validate=True)) if goal else None
    return (choice,step.get('readBytes'),(fact['range'],fact['operation'],fact['at']) if fact else None,
            {k:v for k,v in verdict.items() if k not in ('attempt','decision','source')} if verdict else None)


def compare(a,b):
    assert a.resolve()!=b.resolve()
    first,second = study(a),study(b)
    trials, decisions, goals = 0,0,0
    for panel in protocol['panels']:
        for price in protocol['coldPremiums']:
            for arm in protocol['arms']:
                file = f"{panel['id']}-{price}-{arm}.json.gz"
                left,right = (core.unpack(d/file)['records'] for d in (a,b))
                for w,v in zip(left,right,strict=True):
                    pairs=zip([w['advance'],*w['offers']],[v['advance'],*v['offers']],strict=True)
                    for s,t in pairs:
                        assert s['decision']['id']!=t['decision']['id']
                        assert payload(s)==payload(t)
                        decisions+=1
                        goals+=int(s.get('goal') is not None)
                trials+=1
    def semantic(result):
        for cells in result['panels'].values():
            for cell in cells.values():
                for arm in cell['arms'].values():
                    for field in ('cpuMs','hostWallMs'):
                        arm.pop(field)
        return result
    assert semantic(first)==semantic(second)
    return dict(independentRunPairs=trials,decisionPairs=decisions,goalPairs=goals,
                verified='Each run independently passed the fixed scorer. Matched choices, frozen forecasts, probabilities, budgets, purchased bytes, acquisition semantics, and signed goal verdicts.')


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('repeat',type=Path)
    parser.add_argument('--out',type=Path)
    args=parser.parse_args()
    result=compare(here/'runs',args.repeat)
    if args.out:
        if args.out.exists():
            assert json.loads(args.out.read_bytes())==result
        else:
            with args.out.open('x',encoding='utf8',newline='\n') as out:
                out.write(json.dumps(result,indent=2)+'\n')
    print(json.dumps(result))
