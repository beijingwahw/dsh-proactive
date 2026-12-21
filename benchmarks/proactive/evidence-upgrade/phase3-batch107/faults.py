"""Mutations are applied to original and stored receipts together. No file hashes involved."""
from copy import deepcopy
import gzip
import json
from verify import HERE, load_cases, score, match


def test():
    spec,cases,_ = load_cases()
    arms = ('forced','forced-masked','no-query')
    case = next(c for c in cases if c['key']=='28859b461c5052b2')
    runs = {}
    for arm in arms:
        with gzip.open(HERE/'traces'/(case['key']+'-'+arm+'.json.gz')) as f:
            runs[arm] = json.load(f)
    split = {a:score(spec,case,a,t) for a,t in runs.items()}
    assert match(runs,split,*arms[:2])['laterHits']==1
    for fault in ('invented lift','unknown law','reoptimized action','wrong parent','leaked label',
                  'changed data','timing budget','duplicate attempt','forged alignment'):
        trials = deepcopy(runs)
        trial = trials['forced-masked']
        ledger = trial['state']
        row = ledger['records'][8]
        q = row['information']['decision']
        a = row['decision']
        if fault == 'invented lift':
            q['context']['futureLabel']['nextGoalLift']['inspect:s0'] += .2
        elif fault == 'unknown law':
            a['behaviorProbabilities'] = None
        elif fault == 'reoptimized action':
            a['behaviorProbabilities'] = {s:1-x for s,x in a['behaviorProbabilities'].items()}
        elif fault == 'wrong parent':
            a['context']['actionLawSource'] = q['id']
        elif fault == 'leaked label':
            ledger['learner']['plasticity']['learner']['calibrator']['iso']['history'].append({'p':.5,'y':1})
        elif fault == 'changed data':
            row['observation']['files']['s0'] = row['baseline']['s0']
        elif fault == 'timing budget':
            trial['meters'][-1]['wall'] += 60001
        elif fault == 'duplicate attempt':
            ops = ledger['operations']['records']
            ops[-1]['attempts'][0]['id'] = ops[0]['attempts'][0]['id']
        elif fault == 'forged alignment':
            q['chosenModel'] = 'none'
        trial['receipts'][8] = dict(admission=json.dumps([row['priorDecision'], q]),action=json.dumps(a))
        try:
            if fault == 'forged alignment':
                match(trials,split,*arms[:2])
            else:
                score(spec,case,'forced-masked',trial)
        except AssertionError:
            print('rejected',fault)
        else:
            raise AssertionError(fault)


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('assertions required')
    test()
