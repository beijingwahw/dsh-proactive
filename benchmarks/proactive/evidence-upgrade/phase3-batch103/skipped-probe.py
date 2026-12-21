"""Counterfactual audits at skipped affordable offers; never feed future manifests to the actor."""
import subprocess
from interventions import base, here, query, receipts, record, slot, week


def trial(actor, provider, data, windows, i, original, prior_facts, prior_slots):
    start = windows[i]['at']
    origin = original[provider,start]
    bonuses = origin['context']['allocation']['bonuses']
    bids = {n:p+bonuses[n] for n,p in origin['predictions'].items() if n != base.skip}
    names = sorted(bids)
    probe = names[0]
    for n in names[1:]:
        if bids[n] > bids[probe]+1e-12:
            probe = n
    paths = {}
    for mode in ('wait','visible','masked'):
        facts,history,trace = list(prior_facts),list(prior_slots),[]
        for j,w in enumerate(windows[i:]):
            if w['at'] > start+8*week:
                break
            d = original[provider,w['at']]
            choice,f,available = query(actor,w,facts,history)
            if j == 0 or mode == 'wait':
                assert choice == d['chosenModel'] and f == d['predictions'] and available == d['context']['allocation']['available']
            if j == 0 and mode != 'wait':
                choice = probe
            rid = d['id'] if mode == 'wait' else f'{mode}.{w["at"]}'
            y,gain = None,0.
            if choice != base.skip:
                assert available > 0
                r = record(data,provider,w,choice,rid)
                y,gain = r['outcome']['status'],r['outcome']['hit']-base.price
                if j or mode != 'masked':
                    facts.append(r)
            trace.append([w['at'],choice,available,y,gain])
            history.append(slot(w,choice,f,rid))
        paths[mode] = dict(trace=trace,net=sum(t[-1] for t in trace),future=sum(t[-1] for t in trace[1:]))
    content = paths['visible']['future']-paths['masked']['future']
    purchase = paths['visible']['net']-paths['wait']['net']
    return dict(at=start,receipt=origin['id'],probe=probe,predictedJoint=origin['predictions'][probe],
                predictedBonus=bonuses[probe],futureContentGain=content,netVsWait=purchase,paths=paths)


def evaluate(root):
    data = base.read_corpus(here)
    original = receipts(root,'active')
    out = {}
    with subprocess.Popen(['node','--import','tsx',str(here/'actor.mjs')],cwd=here.parents[3],
                          stdin=subprocess.PIPE,stdout=subprocess.PIPE,encoding='utf8') as actor:
        try:
            for name,calendar in data['streams'].items():
                events,facts,past = [],[],[]
                windows = [w for w in calendar if w['candidates']]
                for i,w in enumerate(windows):
                    at = w['at']
                    d = original[name,at]
                    c = d['chosenModel']
                    contract = d['context']['allocation']
                    if c != base.skip:
                        facts.append(record(data,name,w,c,d['id']))
                    elif (base.split < at <= calendar[-1]['at']-8*week and
                          contract['available'] >= 2 and contract['weeksLeft'] > 0):
                        events.append(trial(actor,name,data,windows,i,original,facts,past))
                    past.append(slot(w,c,d['predictions'],d['id']))
                def tally(key):
                    values = [e[key] for e in events]
                    return dict(positive=sum(v>0 for v in values),zero=values.count(0),negative=sum(v<0 for v in values))
                out[name] = dict(count=len(events),content=tally('futureContentGain'),purchase=tally('netVsWait'),
                    bothPositive=sum(e['futureContentGain']>0 and e['netVsWait']>0 for e in events),events=events)
        finally:
            actor.stdin.close()
        assert actor.wait(timeout=10) == 0
    return out
