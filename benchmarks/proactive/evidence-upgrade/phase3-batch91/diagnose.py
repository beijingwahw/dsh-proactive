"""Post-hoc opportunity diagnostics. Evaluation-only labels never enter the planner."""
import argparse
import json
from collections import Counter

from score import fit, group, here, label, parse, price, protocol, skip, study, unpack, windows


def read_result(row, window):
    d = row['decision']
    name = d['chosenModel']
    if name == skip:
        return None
    ref = next(c for c in window['candidates'] if c['name'] == name)
    bit = int(parse(row['grant']['goal'])['status'] == 'excluded')
    return dict(id=d['id'], name=name, ctx=group(window, ref), evaluation=window['evaluation'], bit=bit)


def first_choice_difference(calendar, history, masked, paid_bit):
    # Up to the first differing action both paths bought exactly the same later members.
    # There is no need to fill in any counterfactual observation after that first difference.
    past = [*history[:-1], {**history[-1], 'bit': paid_bit}]
    for entry in masked['rows']:
        row = parse(entry)
        d = row['decision']
        i = d['context']['window']['index']
        choice, _, _ = fit(calendar, i, past, 'myopic')
        if choice != d['chosenModel']:
            return dict(index=i, observed=d['chosenModel'], alternative=choice)
        observation = read_result(row, calendar[i])
        if observation is not None:
            past.append(observation)
    return None


def diagnostics(provider, run, result):
    calendar = windows(provider)
    census = Counter()
    attainable = 0
    opportunity_windows = 0
    for w in calendar:
        if not w['evaluation'] or not w['candidates']:
            continue
        statuses = [label(c, provider, w['version'])[2] for c in w['candidates']]
        census.update(statuses)
        if 'excluded' in statuses:
            attainable += 1-price
            opportunity_windows += 1
    trunk = [parse(s) for s in run['policies']['myopic']['rows']]
    acquire = [parse(s) for s in run['policies']['acquire']['rows']]
    policy_changes = []
    for x, y in zip(trunk, acquire, strict=True):
        a, b = x['decision'], y['decision']
        assert a['context']['window'] == b['context']['window']
        if a['chosenModel'] != b['chosenModel']:
            assert a['context']['window']['evaluation']
            policy_changes.append(dict(index=a['context']['window']['index'], myopic=a['chosenModel'],
                                       acquire=b['chosenModel'], verdict=parse(y['grant']['goal'])['status'] if y['grant'] else None))
    interventions = []
    for fork, verified in zip(run['forks'], result['events'], strict=True):
        i = fork['index']
        paid = []
        for row in trunk:
            j = row['decision']['context']['window']['index']
            if j >= i:
                break
            observation = read_result(row, calendar[j])
            if observation is not None:
                paid.append(observation)
        observed = read_result(parse(fork['common']['rows'][0]), calendar[i])
        assert observed['id'] == fork['sharedReceipt']
        paid.append(observed)
        actual = first_choice_difference(calendar, paid, fork['masked'], observed['bit'])
        realized = verified['changedChoices']
        assert (actual['index'] if actual else None) == (realized[0] if realized else None)
        other = first_choice_difference(calendar, paid, fork['masked'], 1-observed['bit'])
        interventions.append(dict(index=i, consumer=observed['name'], actualBit=observed['bit'],
                                  actualFirstChange=actual, oppositeBitFirstChange=other))
    return dict(evaluationOffers=dict(sorted(census.items())), evaluationWindowsWithAlert=opportunity_windows,
                clairvoyantNetUpperBound=attainable, acquireNet=result['summary']['net']['acquire'],
                myopicNet=result['summary']['net']['myopic'], realizedPolicyDifferences=policy_changes,
                withAnyPossibleFirstChange=sum(bool(i['oppositeBitFirstChange'] or i['actualFirstChange'])
                                               for i in interventions), forks=interventions)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--write', action='store_true')
    args = parser.parse_args()
    checked = study(here/'runs')
    output = {p: diagnostics(p, unpack(here/'runs'/(p+'.json.gz')), checked[p]) for p in protocol['streams']}
    if args.write:
        with (here/'diagnostics.json').open('x', encoding='utf-8', newline='\n') as f:
            f.write(json.dumps(output, indent=2)+'\n')
    elif (here/'diagnostics.json').exists():
        assert json.loads((here/'diagnostics.json').read_bytes()) == output
    for p, diagnosis in output.items():
        print(p, {k:v for k,v in diagnosis.items() if k != 'forks'})
