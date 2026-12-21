"""Post hoc replay of the original split with independent switches for two feedback channels."""
from itertools import product
import subprocess
from interventions import base, development, here, query, receipts, record, slot


def simulate(actor, data, provider, originals, prefix, training, evaluation, switches):
    old_targets, old_delivery, new_targets, new_delivery = switches
    targets = list(training) if old_targets else []
    delivery = list(training) if old_delivery else []
    past = list(prefix)
    alerts = reads = changed = 0
    trace = []
    for w in evaluation:
        original = originals[provider, w['at']]
        chosen, forecasts, available = query(actor,w,targets,past,delivery_rows=delivery)
        if all(switches):
            assert chosen == original['chosenModel'] and forecasts == original['predictions']
            assert available == original['context']['allocation']['available']
        changed += int(chosen != original['chosenModel'])
        rid = original['id'] if all(switches) else f'sim.{w["at"]}'
        verdict = None
        if chosen != base.skip:
            row = record(data,provider,w,chosen,rid)
            reads += 1
            alerts += row['outcome']['hit']
            verdict = row['outcome']['status']
            if new_targets:
                targets.append(row)
            if new_delivery:
                delivery.append(row)
        trace.append([w['at'],chosen,available,verdict])
        past.append(slot(w,chosen,forecasts,rid))
    return dict(reads=reads,alerts=alerts,net=alerts-reads*base.price,changedFromOriginal=changed,trace=trace)


def evaluate(root, panel, report):
    originals = receipts(root,'active')
    data = base.read_corpus(here if panel == 'primary' else development)
    out = {}
    with subprocess.Popen(['node','--import','tsx',str(here/'actor.mjs')],cwd=here.parents[3],
                          stdin=subprocess.PIPE,stdout=subprocess.PIPE,encoding='utf8') as actor:
        try:
            for provider, stream in data['streams'].items():
                prefix, paid, evaluation = [], [], []
                for w in stream:
                    if not w['candidates']:
                        continue
                    if w['at'] > base.split:
                        evaluation.append(w)
                        continue
                    d = originals[provider,w['at']]
                    prefix.append(slot(w,d['chosenModel'],d['predictions'],d['id']))
                    if d['chosenModel'] != base.skip:
                        paid.append(record(data,provider,w,d['chosenModel'],d['id']))
                variants = {}
                for flags in product((0,1),repeat=4):
                    key = ''.join(map(str,flags))
                    variants[key] = simulate(actor,data,provider,originals,prefix,paid,evaluation,flags)
                for key,control in [('1111','full'),('1100','frozen')]:
                    expected = report['controls'][provider][control]['evaluation']
                    assert all(variants[key][k] == v for k,v in expected.items())
                out[provider] = dict(trainingReceipts=[r['id'] for r in paid],variants=variants)
        finally:
            actor.stdin.close()
        assert actor.wait(timeout=10) == 0
    return out
