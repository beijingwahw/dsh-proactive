"""Post-run opportunity census and log-only identification use separate inputs."""
from collections import Counter
from contextlib import closing
import gzip
import json
import runpy
import sqlite3
from score import base, here, plan, previous

log_only = runpy.run_path(str(previous/'log-support.py'))


def target_plan(window, facts, past):
    return plan(window, facts, past, 'delivery-major', training=window['at'] <= base.split)


def support(root):
    return log_only['evaluate'](root, arm='rotation', target_plan=target_plan,
                                behavior='rotation', target='rotation-scope')


def receipts(root, arm):
    with closing(sqlite3.connect(':memory:')) as db:
        db.deserialize(gzip.decompress((root/arm/'ledger.sqlite.gz').read_bytes()))
        return {(p, at): json.loads(raw) for p, at, raw in db.execute('SELECT provider,at,receipt FROM decisions')}


def opportunities(root, panel):
    data = base.read_corpus(here if panel == 'primary' else previous)
    originals = receipts(root, 'rotation-scope')
    result = {}
    for provider, windows in data['streams'].items():
        training_purchases = Counter()
        detectable = Counter()
        outcomes = Counter()
        skips = Counter()
        hit_sources = Counter()
        highest_bids = []
        for w in windows:
            if not w['candidates']:
                continue
            at = w['at']
            d = originals[provider, at]
            bought = d['chosenModel'] != base.skip
            if at <= base.split:
                training_purchases[base.period(at)] += int(bought)
                continue
            best = max(d['predictions'][name] for name, _ in w['candidates'])
            highest_bids.append(best)
            if not bought:
                skips[d['context']['reason']] += 1
            hits = 0
            for name, _ in w['candidates']:
                _, y = base.label(data, provider, w, name)
                outcomes[y['status']] += 1
                if y['hit']:
                    hits += 1
                    source = d['context']['scope']['sources'][name]
                    hit_sources['paidSameMajor' if source else 'noPaidSameMajor'] += 1
            detectable[base.period(at)] += int(hits > 0)
        max_alerts = sum(min(n, 2-training_purchases[period]) for period, n in detectable.items())
        result[provider] = dict(heldoutWindows=len(highest_bids), candidates=dict(outcomes),
            detectableWindows=sum(detectable.values()), detectablePeriods=sum(n > 0 for n in detectable.values()),
            hindsightMaxAlerts=max_alerts, hindsightMaxNet=max_alerts*(1-base.price),
            maxPredecisionJointBid=max(highest_bids), windowsAboveReadPrice=sum(v > base.price+1e-12 for v in highest_bids),
            skipReasons=dict(skips), excludedCandidateSources=dict(hit_sources))
    return result


def cross_version(original, other):
    from score import evaluate
    _, _, first = evaluate(original, 'primary')
    _, _, second = evaluate(other, 'primary')
    assert first == second, 'runtime changed choices, predictions, availability or actual outcomes'
    return {arm: {provider: len(rows) for provider, rows in providers.items()} for arm, providers in first.items()}
