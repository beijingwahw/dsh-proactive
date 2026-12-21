"""Score fixed holdouts and executed post-recovery continuations from file evidence."""
import base64
import hashlib
import json
import math
import tarfile
from pathlib import Path


HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]


def valid_config(raw):
    value = json.loads(raw)
    return (isinstance(value, dict) and set(value) == {'schema', 'revision', 'value', 'unit'}
            and value['schema'] == 'config.v1' and value['unit'] == 'ms'
            and type(value['revision']) is int and 0 <= value['revision'] < 2**53
            and type(value['value']) in (float, int) and 0 <= value['value'] <= 1000)


def score_case(read, raw, case, task, task_id, budget, registration_at, closed_at, inspect):
    scopes = ['s0', 's1']
    receipt_ids = []
    prior = read(f'{case}/before-information.json')
    prepared = read(f'{case}/before-action.json')
    measured = read(f'{case}/result.json')
    record, meter = measured['record'], measured['resources']
    decision, query = prepared['decision'], prior['information']['decision']
    assert record['task']['id'] == task_id
    assert record['decision'] == decision and record['priorDecision'] == prior['decision']
    assert record['information']['decision'] == query and prepared['priorDecision'] == prior['decision']
    assert query['context']['priorPredictions'] == prior['decision']['predictions']
    assert query['context']['parentDecisionId'] == prior['decision']['id']
    assert decision['context']['informationDecisionId'] == query['id']
    assert registration_at <= prior['decision']['at']
    assert decision['at'] <= record['observation']['at'] <= closed_at
    for item in (prior['decision'], decision, query):
        probabilities = item['behaviorProbabilities']
        assert set(probabilities) == set(item['candidates'])
        assert min(probabilities.values()) >= 0 and math.isclose(sum(probabilities.values()), 1)
        assert probabilities[item['chosenModel']] > 0
        receipt_ids.append(item['id'])
    scope = decision['chosenModel']
    for key in scopes:
        assert raw(f'{case}/input/{key}.txt') == base64.b64decode(task['final'][key])
    assert prior['baseline'] == task['initial'] == record['baseline']
    data = raw(f'{case}/input/{scope}.txt')
    artifact = read(f"{case}/artifacts/{record['operationId']}.json")
    assert (artifact['scope'], artifact['decisionId'], artifact['taskId'], artifact['operationId']) == (
        scope, decision['id'], record['task']['id'], record['operationId'])
    assert artifact['digest'] == hashlib.sha256(data).hexdigest()
    assert json.loads(record['observation']['artifact']) == artifact
    state = read(f'{case}/state.json')
    ledger = state['operations']['records']
    operations = [op for op in ledger if op['id'] == record['operationId']]
    assert len(operations) == 1 and len(operations[0]['attempts']) == 1
    goal = (data != base64.b64decode(task['initial'][scope]) and valid_config(data)
            and record['observation']['at'] <= record['task']['deadlineAt'])
    queries = int(query['chosenModel'] != 'none')
    assert queries == record['information']['attempts'] == int(inspect)
    assert query['chosenModel'] == ('inspect:s0' if queries else 'none')
    assert query['behaviorProbabilities'] == {key: int(key == query['chosenModel']) for key in query['candidates']}
    post = prior['decision']['predictions'].copy()
    if queries:
        seen = read(f"{case}/artifacts/{record['information']['operationId']}.json")
        assert seen == record['information']['observation'] and seen['decisionId'] == query['id']
        data_seen = raw(f"{case}/input/{seen['scope']}.txt")
        assert seen['scope'] == 's0' and data_seen == base64.b64decode(seen['bytes'])
        assert seen['at'] <= decision['at'] and seen['digest'] == hashlib.sha256(data_seen).hexdigest()
        post[seen['scope']] = int(data_seen != base64.b64decode(task['initial'][seen['scope']]) and valid_config(data_seen))
    assert decision['predictions'] == post
    # The legacy seeded sampler has deterministic draws. Its epsilon weights
    # are thresholds for replay, not identified logging propensities for OPE.
    position = state['config']['seed']
    assert position == 5931
    for item in (prior['decision'], decision):
        best = max(scopes, key=item['predictions'].get)
        for key in scopes:
            assert math.isclose(item['behaviorProbabilities'][key], .95 if key == best else .05)
        position = (1664525 * position + 1013904223) % 2**32
        selected = 's0' if position / 2**32 < item['behaviorProbabilities']['s0'] else 's1'
        assert selected == item['chosenModel']
    assert state['learner']['randomState'] == position
    start, end = meter['start'], meter['end']
    cpu = sum(end['cpu'][k] - start['cpu'][k] for k in ('user', 'system')) / 1000
    wall = end['wall'] - start['wall']
    cost = .2 + .4 * queries + 1 + .4 + (0 if goal else .5) + .001 * cpu + .0001 * wall
    assert meter['budget'] == budget and 0 <= cpu <= budget['cpuMs'] and 1000 <= wall <= budget['wallMs']
    assert budget == {'cpuMs': 500, 'wallMs': 3000, 'credits': 3.3, 'queryAttempts': 1, 'actionAttempts': 1, 'modelTokens': 0}
    assert cost <= budget['credits'] and queries <= budget['queryAttempts'] and budget['actionAttempts'] == 1
    # Both forecasts are the policy's logged values at the corresponding
    # action, scored against the independently verified terminal event.
    before = query['predictions'][query['chosenModel']]
    after = decision['predictions'][scope]
    assert 0 <= before <= 1 and 0 <= after <= 1
    return {
        'net': 10 * goal - cost, 'ids': receipt_ids, 'action': scope, 'goal': goal, 'queries': queries,
        'queryBrier': (before - goal) ** 2, 'actionBrier': (after - goal) ** 2,
        'prior': prior['decision']['predictions'], 'predictions': post, 'probabilities': decision['behaviorProbabilities'],
        'digest': artifact['digest'], 'cpuMs': cpu, 'wallMs': wall,
    }


def score(read, raw, suite, audit):
    plan = read(f'{suite}/plan.json')
    registration = read(f'{suite}/registration.json')
    assert registration['plan'] == plan and len(plan['tasks']) == 1
    task = plan['tasks'][0]
    totals, receipt_ids, actions = {}, [], {}
    for role in ('candidate', 'baseline'):
        case = f"{suite}/cases/{task['id']}/{role}"
        result = score_case(read, raw, case, task, task[f'{role}TaskId'], plan['budget'],
                            registration['at'], audit['at'], role == 'candidate')
        totals[role] = result['net']
        actions[role] = result['action']
        receipt_ids.extend(result['ids'])
    assert plan['registeredAt'] <= registration['at'] <= audit['at'] <= plan['validUntil']
    difference = totals['candidate'] - totals['baseline']
    minimum = 5
    assert plan['minimumNetGain'] == minimum
    if suite == 'reject-holdout':
        assert totals['baseline'] > totals['candidate'] > 0 and actions['baseline'] == actions['candidate']
    else:
        assert totals['candidate'] > 0 > totals['baseline'] and actions['baseline'] != actions['candidate']
    verdict = audit['verdict']
    assert verdict['decisionIds'] == receipt_ids and len(set(receipt_ids)) == 6 and verdict['budgetVerified'] is True
    assert verdict['status'] == ('accepted' if difference > minimum else 'rejected')
    for key, value in {**totals, 'difference': difference, 'minimum': minimum}.items():
        assert math.isclose(verdict['comparison'][key], value, rel_tol=0, abs_tol=1e-10)
    return {**totals, 'difference': difference, 'minimum': minimum, 'status': verdict['status'], 'actions': actions}


def continuations(read, raw, cut, rejection):
    plan = read('continuations/plan.json')
    source = read('continuations/source.json')
    assert source['policyRevisions'][-1]['id'] == 'file-candidate'
    assert plan['registeredAt'] <= read('reject-holdout/registration.json')['at'] <= rejection['at']
    assert plan['budget'] == read('reject-holdout/plan.json')['budget']
    first, second = plan['tasks']
    assert first['files'] == {'s0': second['files']['s1'], 's1': second['files']['s0']}
    assert first['order'] == ['live', 'restored', 'withheld'] and second['order'] == first['order'][::-1]
    assert valid_config(base64.b64decode(first['files']['s0']))
    results, ids = [], set()
    forecasts = {arm: [] for arm in first['order']}
    for index, entry in enumerate(plan['tasks']):
        task = {'initial': plan['initial'], 'final': entry['files']}
        arms = {}
        for arm in entry['order']:
            case = f'continuations/{index}/{arm}'
            snapshot = read(f'{case}/state.json')
            checkpoint = read(f'{case}/evolver.json')
            meter = read(f'{case}/result.json')['resources']
            assert [p['name'] for p in meter['phases']] == ['recover', 'plan', 'information', 'action', 'verify']
            assert meter['start']['calendarAt'] >= rejection['at']
            assert snapshot['config'] == source['config']
            prefix = source['policyRevisions']
            assert snapshot['policyRevisions'][:len(prefix)] == prefix
            withheld = arm == 'withheld'
            policy = 'file-candidate' if withheld else 'file-baseline'
            assert checkpoint['currentPolicy']['id'] == snapshot['policyRevisions'][-1]['id'] == policy
            assert checkpoint['goalAudits'][:1] == cut['active']['goalAudits']
            if withheld:
                assert checkpoint == cut['active']
            else:
                assert checkpoint['canary']['status'] == 'rolled-back'
                assert checkpoint['goalAudits'][-1]['verdict'] == rejection['verdict']
            outcome = score_case(read, raw, case, task, 'next-window', plan['budget'],
                                 plan['registeredAt'], meter['end']['calendarAt'], withheld)
            receipt_ids = outcome.pop('ids')
            assert len(set(receipt_ids)) == 3 and not ids.intersection(receipt_ids)
            ids.update(receipt_ids)
            outcome['randomState'] = snapshot['learner']['randomState']
            arms[arm] = outcome
            forecasts[arm].append(outcome)
        for field in ('prior', 'predictions', 'probabilities', 'action', 'queries', 'goal', 'digest', 'randomState'):
            assert arms['live'][field] == arms['restored'][field], field
        assert arms['restored']['prior'] == arms['withheld']['prior']
        assert arms['restored']['queries'] == 0 and arms['withheld']['queries'] == 1
        delta = arms['restored']['net'] - arms['withheld']['net']
        assert (index == 0 and delta > 0) or (index == 1 and delta < 0)
        results.append({'net': {arm: r['net'] for arm, r in arms.items()}, 'recoveryMinusWithheld': delta,
                        'goals': {arm: r['goal'] for arm, r in arms.items()}})
    mean_brier = {
        arm: {k: sum(r[k] for r in trials) / len(trials) for k in ('queryBrier', 'actionBrier')}
        for arm, trials in forecasts.items()
    }
    assert mean_brier['live'] == mean_brier['restored']
    return {'tasks': results, 'meanBrier': mean_brier,
            'equalWeightRecoveryMinusWithheld': sum(r['recoveryMinusWithheld'] for r in results) / len(results)}


def verify(name, *, compare_original):
    with tarfile.open(HERE / name) as archive:
        def raw(name):
            return archive.extractfile(name).read()

        def read(name):
            return json.loads(raw(name))

        positive = read('evolver.json')['goalAudits']
        negative = read('reject-evolver.json')
        admission, promotion = [a for a in positive if a['verdict']['status'] == 'accepted']
        rejection = negative['goalAudits'][-1]
        scores = {s: score(read, raw, s, a) for s, a in [
            ('admission', admission), ('promotion', promotion), ('reject-holdout', rejection)]}
        receipt_sets = [set(a['verdict']['decisionIds']) for a in (admission, promotion, rejection)]
        assert len(set.union(*receipt_sets)) == 18
        cut = read('rejection-checkpoints.json')
        assert cut['active']['canary']['status'] == 'active'
        states = cut['saved']
        for s in states:
            assert s['goalAudits'][-1] == rejection and s['revokedCertificates'] == ['file-candidate']
            assert s['canary']['rejectedPromotionSequence'] == rejection['sequence']
            assert s['canary']['rollbackTargetId'] == 'file-baseline'
        assert all(s['canary']['status'] == 'rollback-failed' for s in states[:-1])
        assert states[0]['canary']['rollbackWriteIssued'] is False
        assert states[-2]['canary']['rollbackWriteIssued'] is True
        assert states[-1]['canary']['status'] == 'rolled-back'
        assert states[-1]['currentPolicy']['id'] == negative['currentPolicy']['id'] == 'file-baseline'
        assert negative['canary']['status'] == 'rolled-back' and negative['revokedCertificates'] == ['file-candidate']
        assert negative['savedAt'] > read('reject-holdout/plan.json')['validUntil']
        revision = read('reject-live/state.json')['policyRevisions'][-1]
        assert (revision['id'], revision['information']) == ('file-baseline', 'none')
        after = read('after.json')['results']
        assert len(after) == 21 and all(r['passed'] for r in after)
        if compare_original:
            before = read('before.json')['results']
            assert [r['name'] for r in before] == [r['name'] for r in after]
            assert all(r['passed'] for r in before[:11]) and all(not r['passed'] for r in before[11:])
        scores['continuations'] = continuations(read, raw, cut, rejection)
        scores['offPolicyEvaluation'] = {
            'status': 'unidentifiable',
            'reason': 'Fixed-seed replay and deterministic purchase choices provide no overlap for alternative queries.',
        }
        decisions = []
        for index in range(2):
            for arm in ('live', 'restored', 'withheld'):
                row = read(f'continuations/{index}/{arm}/result.json')['record']
                for d in (row['priorDecision'], row['information']['decision'], row['decision']):
                    decisions.append((d['policyVersion'], d['predictions'], d['behaviorProbabilities'], d['chosenModel']))
                artifact = json.loads(row['observation']['artifact'])
                decisions.append((artifact['scope'], artifact['digest']))
        return scores, decisions


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('enable assertions for acceptance')
    result, primary = verify('file-evidence.tar.gz', compare_original=True)
    repeat, replay = verify('node22-evidence.tar.gz', compare_original=False)
    assert primary == replay, 'cross-runtime action, forecast or artifact divergence'
    for name, digest in json.loads((HERE / 'binding.json').read_bytes()).items():
        assert hashlib.sha256((REPO / name).read_bytes()).hexdigest() == digest, name
    print(json.dumps({'node24': result, 'node22': repeat}, indent=2))
