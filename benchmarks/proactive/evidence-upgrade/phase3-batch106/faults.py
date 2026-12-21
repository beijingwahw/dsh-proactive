"""The independent scorer must reject consistent forgeries, even without file hashes."""
from copy import deepcopy
import gzip
import json
from verify import HERE, score


def corrupt_forecast(trace, i):
    receipt = trace['receipts'][i]
    prior, query = json.loads(receipt['admission'])
    prior['context']['conditionalPredictions']['s0'] = .123456
    receipt['admission'] = json.dumps([prior,query])
    trace['state']['records'][i]['priorDecision'] = prior


def corrupt_price(trace, i):
    receipt = trace['receipts'][i]
    prior, query = json.loads(receipt['admission'])
    query['context']['inspectionReserve']['reservationValue'] += .1
    receipt['admission'] = json.dumps([prior,query])
    trace['state']['records'][i]['information']['decision'] = query


def unknown_law(trace, i):
    receipt = trace['receipts'][i]
    action = json.loads(receipt['action'])
    action['behaviorProbabilities'] = None
    receipt['action'] = json.dumps(action)
    trace['state']['records'][i]['decision'] = action


def fake_artifact(trace, i):
    record = trace['state']['records'][i]
    artifact = json.loads(record['observation']['artifact'])
    artifact['digest'] = '0'*64
    record['observation']['artifact'] = trace['artifacts'][record['operationId']+'.json'] = json.dumps(artifact)


def change_audit_anchor(trace, _):
    trace['state']['learner']['plasticity']['chainAnchor'] = '0'*64


def claim_success(trace, i):
    trace['state']['records'][i]['verdict']['netValue'] += 10


def duplicate_attempt(trace, _):
    ops = trace['state']['operations']['records']
    ops[1]['attempts'][0]['id'] = ops[0]['attempts'][0]['id']


def test():
    spec = json.loads((HERE/'protocol.json').read_bytes())
    case, arm = spec['cases'][0], spec['candidate']
    with gzip.open(HERE/'traces'/(case['key']+'-'+arm+'.json.gz')) as f:
        original = json.load(f)
    score(spec, case, arm, original)
    for edit in (corrupt_forecast, corrupt_price, unknown_law, fake_artifact, change_audit_anchor,
                 claim_success, duplicate_attempt):
        trace = deepcopy(original)
        edit(trace, 9)
        try:
            score(spec, case, arm, trace)
        except AssertionError:
            print('rejected', edit.__name__)
        else:
            raise AssertionError(edit.__name__)


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('assertions are required')
    test()
