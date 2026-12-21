"""Mutate originals and stored copies together. No file hashes are consulted."""
from copy import deepcopy
import gzip
import json
from verify import HERE, load_cases, score, match


def test():
    spec,cases,_ = load_cases()
    arms = ('four-step','masked','no-query')
    # Use the first path with a genuine extra observation, in pre-registered order.
    for case in cases:
        runs = {}
        for arm in arms:
            with gzip.open(HERE/'traces'/(case['key']+'-'+arm+'.json.gz')) as f:
                runs[arm] = json.load(f)
        totals = {a:score(spec,case,a,t) for a,t in runs.items()}
        pair = match(runs,totals,*arms[:2])
        if pair['extraLabel']:
            break
    assert pair['extraLabel']
    index = 8+pair['readAt']
    for fault in ('inflated horizon','swapped lag','invented uplift','unearned policy gain',
                  'missing probability','reselected action','wrong action parent','label leakage',
                  'forged file','resource cap','attempt reuse','misaligned control'):
        trials = deepcopy(runs)
        trial = trials['masked']
        ledger = trial['state']
        row = ledger['records'][index]
        q = row['information']['decision']
        a = row['decision']
        plan = q['context']['futureLabel']
        key = q['chosenModel']
        if fault == 'inflated horizon':
            plan['horizon'] += 1
        elif fault == 'swapped lag':
            curve = plan['stepGoalLift'][key]
            assert len(curve)>1
            curve[0] += .01
            curve[1] -= .01
        elif fault == 'invented uplift':
            plan['stepGoalLift'][key][0] += .1
            q['context']['predictedGain'][key] += 1.05
        elif fault == 'unearned policy gain':
            row['verdict']['netValue'] += 10
        elif fault == 'missing probability':
            a['behaviorProbabilities'] = None
        elif fault == 'reselected action':
            a['behaviorProbabilities'] = {s:1-x for s,x in a['behaviorProbabilities'].items()}
        elif fault == 'wrong action parent':
            a['context']['actionLawSource'] = q['id']
        elif fault == 'label leakage':
            ledger['learner']['plasticity']['learner']['calibrator']['iso']['history'].append({'p':.5,'y':1})
        elif fault == 'forged file':
            row['observation']['files']['s0'] = row['baseline']['s0']
        elif fault == 'resource cap':
            trial['meters'][-1]['wall'] += 60001
        elif fault == 'attempt reuse':
            ops = ledger['operations']['records']
            ops[-1]['attempts'][0]['id'] = ops[0]['attempts'][0]['id']
        elif fault == 'misaligned control':
            q['chosenModel'] = 'none'
        trial['receipts'][index] = dict(admission=json.dumps([row['priorDecision'], q]),action=json.dumps(a))
        try:
            if fault == 'misaligned control':
                match(trials,totals,*arms[:2])
            else:
                score(spec,case,'masked',trial)
        except AssertionError:
            print('rejected',fault)
        else:
            raise AssertionError(fault)


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('assertions required')
    test()
