"""Score conditional transfer on the prospective receipts and explain source coverage."""
from study import base,corpus_for,discover,ordinary,old,receipts


def evaluate(root,panel):
    data = corpus_for(panel)
    originals = receipts(root,'pin-probe')
    results = {}
    for provider,windows in data['streams'].items():
        paid,past = [],[]
        windows_with_weight = changed = tested = reproduced = 0
        sum_pin = sum_lag = 0.
        evidence = []
        anchor = None
        for w in windows:
            if not w['candidates']:
                continue
            d = originals[provider,w['at']]
            c = d['chosenModel']
            ctx = d['context']
            if w['at'] > base.split:
                comparable = [n for n,i in ctx['pin']['candidates'].items() if i['weight'] > 0]
                windows_with_weight += bool(comparable)
                control = ordinary(w,paid,past,'delivery-lag-probe','full')[0]
                alternative = discover(w,past,ctx['allocation']['available'],control)['probe'] or control
                changed += int(alternative != c)
                for n in comparable:
                    _,y = base.label(data,provider,w,n)
                    if y['usable']:
                        tested += 1
                        reproduced += y['declaration'] == dict(w['candidates'])[n]
                        sum_pin += (ctx['pin']['candidates'][n]['conditionalHit']-y['hit'])**2
                        sum_lag += (ctx['lag']['candidates'][n]['probability']-y['hit'])**2
                if panel == 'development' and provider == '@tanstack/query-core' and w['at'] == 1736035200000:
                    n = '@tanstack/vue-query'
                    anchor = dict(receipt=d['id'],offered=dict(w['candidates'])[n],upstream=w['version'],choice=c,
                        sources=ctx['pin']['candidates'][n]['sources'],priorPaidVersions=[r['consumerVersion'] for r in paid if r['name']==n],
                        firstChoice=ctx['discovery']['firstChoices'][n],forecast=d['predictions'][n])
            if c != base.skip:
                row = old.record(data,provider,w,c,d['id'])
                evidence.append(dict(receipt=d['id'],at=w['at'],consumer=c,version=row['consumerVersion'],
                    status=row['outcome']['status'],declaration=row['outcome']['declaration'],probe=ctx['discovery']['probe'] is not None))
                paid.append(row)
            past.append(old.slot(w,c,d['predictions'],d['id']))
        results[provider] = dict(windowsWithPositiveWeight=windows_with_weight,samePrefixChangedActions=changed,
            assessableWeightedCandidates=tested,actuallyPinned=reproduced,weightedPinBrier=sum_pin/tested if tested else None,
            weightedLagBrier=sum_lag/tested if tested else None,paidEvidence=evidence,developmentAnchor=anchor)
    return results
