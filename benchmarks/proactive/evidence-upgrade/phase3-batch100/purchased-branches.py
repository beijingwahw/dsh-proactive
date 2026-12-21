"""Post hoc attribution of ordinary purchases; never feed these values to the live actor."""
import gzip
import json
import sqlite3
from pathlib import Path
import sys

from grade import branch, choose, corpus, cutoff, here, observe, period, skip, slot
from reference import week


def evaluate(root):
    db=sqlite3.connect(':memory:')
    try:
        db.deserialize(gzip.decompress((root/'evidence/ledger.sqlite.gz').read_bytes()))
        receipts={(p,at):json.loads(raw) for p,at,raw in db.execute('SELECT provider,at,receipt FROM decisions')}
    finally: db.close()
    reports={}
    for provider,windows in corpus['streams'].items():
        facts=[];past=[];events=[]
        for i,w in enumerate(windows):
            if not w['candidates']: continue
            at=w['at'];d=receipts[provider,at]
            chosen,_,contract,preds=choose(w,facts,past,'evidence','full')
            assert d['chosenModel']==chosen and d['predictions']==preds
            if chosen!=skip:
                outcome=observe(provider,w,chosen,d['id'])
                if at>cutoff:
                    start=period(at)
                    paths=branch(provider,windows,i,facts,past,start,d['id'],chosen,preds)
                    for step in paths['visible']['trace']:
                        actual=receipts[provider,step['at']]
                        assert (step['choice'],step['predictions'],step['available'])==(
                            actual['chosenModel'],actual['predictions'],actual['context']['allocation']['available'])
                    if outcome['status']=='unsupported':
                        assert paths['visible']==paths['masked']
                    events.append(dict(at=at,receipt=d['id'],candidate=chosen,status=outcome['status'],period=start,
                        complete=start+7*week<=windows[-1]['at'],forecast=preds[chosen],informationBonus=contract['bonuses'][chosen],paths=paths))
                if outcome['status']!='unsupported': facts.append(outcome)
            past.append(slot(w,chosen,preds,d['id']))
        first={}
        for row in events:
            if row['complete']: first.setdefault(row['period'],row)
        reports[provider]=dict(heldOutPaid=len(events),unlabelled=sum(e['status']=='unsupported' for e in events),
            changedFutureChoices=sum(any(a['choice']!=b['choice'] for a,b in zip(
                e['paths']['visible']['trace'],e['paths']['masked']['trace'],strict=True)) for e in events),
            completeDistinctPeriods=len(first),firstPerPeriodContentGain=sum(e['paths']['contentGain'] for e in first.values()) if first else None,
            firstPerPeriodPurchaseGain=sum(e['paths']['purchaseGain'] for e in first.values()) if first else None,events=events)
    return reports


if __name__=='__main__':
    if not __debug__: raise RuntimeError('assertions must be enabled')
    print(json.dumps(evaluate(Path(sys.argv[1]) if len(sys.argv)>1 else here),indent=2))
