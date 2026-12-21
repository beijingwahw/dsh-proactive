"""When does a single extra label first change goal achievement? Fixed-path diagnostic only."""
from collections import Counter
import json
import sys
from frontier import HERE, load_cases, replay


def diagnosis():
    _, cases, _ = load_cases()
    saved = json.loads((HERE/'frontier.json').read_bytes())['paths']
    groups = {}
    assert len(cases) == len(saved)
    for case, path in zip(cases, saved):
        assert (case['key'],case['cohort']) == (path['key'],path['cohort'])
        counts = groups.setdefault(path['cohort'],dict(netPositive=Counter(),netNegative=Counter(),netNeutral=0))
        baseline = replay(case,None,None)
        for i in range(8,23):
            j = 1-baseline[i][0]
            branch = replay(case,i,j)
            row = path['alternatives'][2*(i-8)+j]
            assert not row['redundant'] and row['scope']=='s'+str(j)
            deltas = [x[1]-y[1] for x,y in zip(branch[i+1:],baseline[i+1:])]
            net = sum(deltas)
            assert net == row['laterGoalDelta'] and deltas[0] == row['nextGoalDelta']
            if net > 0:
                counts['netPositive'][str(1+deltas.index(1))] += 1
            elif net < 0:
                counts['netNegative'][str(1+deltas.index(-1))] += 1
            else:
                counts['netNeutral'] += 1
    return groups


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('assertions required')
    result = diagnosis()
    out = HERE/'latency.json'
    if sys.argv[1:] == ['--record']:
        with out.open('x',encoding='utf8') as f:
            json.dump(result,f,indent=2)
    else:
        assert not sys.argv[1:] and json.loads(out.read_bytes()) == result
    print(json.dumps(result))
