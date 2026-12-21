"""Compare independent executions by logical identity and reject corrupted, rehashed branches."""
import argparse
import base64
import copy
import hashlib
import json
from pathlib import Path

from score import encode, grade, here, parse, protocol, study, unpack


def paths(run):
    for arm, path in run['policies'].items():
        yield arm, path
    for fork in run['forks']:
        for leg in ('common', 'noPurchase', 'visible', 'masked', 'skipped'):
            yield f"fork/{fork['index']}/{leg}", fork[leg]


def identities(run):
    mapping = {}
    for name, path in paths(run):
        for raw in path['rows']:
            row = parse(raw)
            decision = row['decision']
            slot = f"{name}/{decision['context']['window']['index']}"
            mapping[decision['id']] = slot
            if row['grant']:
                attempt = row['grant']['record']['attempts'][0]
                mapping[attempt['id']] = slot + '/attempt'
    return mapping


def canonical_row(raw, resolve):
    row = parse(raw)
    # grade() has already verified original bytes, the physical hash chain, and
    # strict equality of the captured decision and the decision in settlement.
    row.pop('previous')
    row.pop('original')
    decision = row['decision']
    decision['id'] = resolve[decision['id']]
    for stats in decision['context']['statistics'].values():
        for field in ('origins', 'slots'):
            stats[field] = [resolve[r] for r in stats[field]]
    event = row['settled']
    event.pop('decision')
    for costs in (row['costs'], event['costs']):
        for timing in ('waitingMs', 'actionMs', 'reasoningMs'):
            costs.pop(timing)
    grant = row['grant']
    if grant:
        goal = parse(grant['goal'])
        for key in ('sourceDecision', 'attempt'):
            goal[key] = resolve[goal[key]]
        grant['goal'] = goal
        attempt = grant['record']['attempts'][0]
        for key in ('id', 'receiptId'):
            attempt[key] = resolve[attempt[key]]
    return row


def compare(a, b, provider):
    left, right = identities(a), identities(b)
    assert left.keys().isdisjoint(right.keys()), 'independent attempts reused physical IDs'
    assert len(a['forks']) == len(b['forks'])
    for f, g in zip(a['forks'], b['forks'], strict=True):
        assert (f['index'], f['target']) == (g['index'], g['target'])
        for key in ('rootDecision', 'sharedReceipt'):
            assert left[f[key]] == right[g[key]]
    decisions = 0
    for (name, x), (other, y) in zip(paths(a), paths(b), strict=True):
        assert name == other
        assert (x['restored'] is not None) == (name in a['policies'])
        assert y['restored'] is None
        for p, q in zip(x['rows'], y['rows'], strict=True):
            assert canonical_row(p, left) == canonical_row(q, right), (provider, name)
            decisions += 1
    return decisions



def rewrite(path, index, edit):
    anchor = path['seedAnchor']
    for j, item in enumerate(path['rows']):
        row = parse(item)
        row['previous'] = anchor
        if j == index:
            edit(row)
        raw = encode(row).encode()
        path['rows'][j] = base64.b64encode(raw).decode()
        anchor = hashlib.sha256(raw).hexdigest()
    path['anchor'] = anchor


def alter_frozen_forecast(row):
    d = row['decision']
    name = d['candidates'][0]
    d['predictions'][name] = (d['predictions'][name] + .5) % 1
    row['original'] = base64.b64encode(encode(d).encode()).decode()
    row['settled']['decision'] = copy.deepcopy(d)
    next(a for a in row['settled']['arms'] if a['modelId'] == name)['estimatedProb'] = d['predictions'][name]


def negative_controls(provider, run, result):
    # Exercise an actual changed prediction with the hidden result still in the ledger.
    e = next(e for e in result['events'] if e['changedForecastWindows'])
    index = next(i for i, f in enumerate(run['forks']) if f['index'] == e['index'])
    passed = []
    for mutation in ('visible-history-in-masked-branch', 'self-consistent-wrong-forecast',
                     'skip-reported-as-a-hit', 'wrong-common-receipt'):
        bad = copy.deepcopy(run)
        f = bad['forks'][index]
        if mutation == 'visible-history-in-masked-branch':
            # Move both genuine branches. Physical IDs remain unique and both chains are valid.
            f['masked'], f['visible'] = f['visible'], f['masked']
        elif mutation == 'self-consistent-wrong-forecast':
            rewrite(f['visible'], 0, alter_frozen_forecast)
        elif mutation == 'skip-reported-as-a-hit':
            rewrite(f['noPurchase'], 0, lambda row: row['settled'].update(outcome=1, quality=1))
            # Continue the skip chain from the recomputed seed to keep its hashes valid.
            f['skipped']['seedAnchor'] = f['noPurchase']['anchor']
            rewrite(f['skipped'], -1, lambda row: None)
        else:
            f['sharedReceipt'] = f['rootDecision']
        try:
            grade(provider, bad)
        except AssertionError:
            passed.append(mutation)
        else:
            raise AssertionError(f'accepted corrupted report: {mutation}')
    return passed


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('uninterrupted', type=Path)
    parser.add_argument('--resumed', type=Path, default=here/'runs')
    args = parser.parse_args()
    resumed = study(args.resumed)
    uninterrupted = study(args.uninterrupted)
    for provider in protocol['streams']:
        a = unpack(args.resumed/(provider+'.json.gz'))
        b = unpack(args.uninterrupted/(provider+'.json.gz'))
        count = compare(a, b, provider)
        assert count == resumed[provider]['distinctPhysicalDecisions'] == uninterrupted[provider]['distinctPhysicalDecisions']
        assert resumed[provider]['summary'] == uninterrupted[provider]['summary']
        rejected = negative_controls(provider, a, resumed[provider])
        print(provider, 'matching semantic decisions', count, 'rejected', ', '.join(rejected))
