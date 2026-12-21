"""Rebuild original choices, then independently evaluate interventions on fixed exogenous release windows."""
import base64
from datetime import datetime, timezone
import gzip
import hashlib
import json
from pathlib import Path
import runpy
import sqlite3
import sys

here=Path(__file__).resolve().parent
common=runpy.run_path(str(here.parent/'phase3-batch96/grade.py'))
grade=common['grade']
plan=common['reference']
classify=common['classify']
cutoff=common['cutoff']
price=.25
week=604800000
base_policy='transported-release-review.v1/range'
skip='@skip'
raw=(here/'inputs.json.gz').read_bytes()
assert hashlib.sha256(raw).hexdigest()=='0b9342621f243500cd88149ecc0f866eca04e448f7ba07072507ee9e7b00c082'
corpus=json.loads(gzip.decompress(raw))


def probe(context, history, choice, reason, forecast):
    prior=max((int(r['upstream'].split('.')[0]) for r in history),default=None)
    assert 'priorPaidMajor' in context and context['priorPaidMajor']==(None if prior is None else str(prior))
    current=int(context['upstream'].split('.')[0])
    if choice==skip and prior is not None and current>prior:
        names=[r['name'] for r in context['candidates']]
        return min(names,key=lambda n:(-forecast[n],n)),'major-change-probe'
    return choice,reason


def window(w):
    return dict(version=w['version'],evaluation=True,candidates=[dict(name=n,version=v) for n,v in w['candidates']])


def verified(provider,w,name,receipt):
    ref=next((n+'@'+v for n,v in w['candidates'] if n==name))
    member=corpus['members'][ref]
    body=base64.b64decode(member['bytes'],validate=True)
    assert hashlib.sha256(body).hexdigest()==member['digest']
    decl=json.loads(body).get('dependencies',{}).get(provider)
    status=classify(decl,w['version'])
    return dict(id=receipt,name=name,upstream=w['version'],hit=int(status=='excluded'),declaration=decl,eval=True)


def continuation(provider,windows,prior):
    history=list(prior)
    choices=[]
    net=0
    for w in windows:
        chosen,*_=plan(window(w),history,'range',price,0,classify)
        choices.append(chosen)
        if chosen!=skip:
            label=verified(provider,w,chosen,'branch/'+str(w['at'])+'/'+chosen)
            history.append(label)
            net+=label['hit']-price
    return choices,net


def forks(root):
    db=sqlite3.connect(':memory:')
    db.deserialize(gzip.decompress((root/'ledger.sqlite.gz').read_bytes()))
    studies={}
    for provider,calendar in corpus['streams'].items():
        history=[]
        events=[]
        for w in calendar:
            if not w['candidates']:
                continue
            raw,=db.execute('SELECT receipt FROM decisions WHERE provider=? AND at=? AND tenant=?',(provider,w['at'],'replication')).fetchone()
            receipt=json.loads(raw)
            name=receipt['chosenModel']
            if name==skip: continue
            label=verified(provider,w,name,receipt['id'])
            at=w['at']
            if receipt['context']['reason']=='major-change-probe':
                entry=dict(at=at,date=datetime.fromtimestamp(at/1000,timezone.utc).date().isoformat(),decision=receipt['id'],
                           upstream=w['version'],priorMajor=receipt['context']['priorPaidMajor'],chosen=name,
                           immediate=label['hit']-price,afterCutoff=at>cutoff,complete=at+12*week<=calendar[-1]['at'])
                if entry['afterCutoff'] and entry['complete']:
                    future=[f for f in calendar if at<f['at']<=at+12*week and f['candidates']]
                    exposed,en=continuation(provider,future,[*history,label])
                    masked,mn=continuation(provider,future,history)
                    # Priced continuation uses only visible declarations; the hidden purchase and skip
                    # share the same information, but differ by the index action's reward and charge.
                    entry.update(futureWindows=len(future),exposedFuture=exposed,maskedFuture=masked,
                        skipIndexFuture=masked,exposedFutureNet=en,maskedFutureNet=mn,skipIndexFutureNet=mn,
                        changedFuture=sum(a!=b for a,b in zip(exposed,masked,strict=True)),
                        contentGain=en-mn,totalGain=label['hit']-price+en-mn)
                events.append(entry)
            history.append(label)
        eligible=[e for e in events if 'contentGain' in e]
        independent=[]
        for e in eligible:
            if not independent or e['at']>independent[-1]['at']+12*week:
                independent.append(e)
        studies[provider]=dict(events=events,eligible=len(eligible),nonoverlapping=[e['decision'] for e in independent],
            contentNet=sum(e['contentGain'] for e in independent) if independent else None,
            totalGain=sum(e['totalGain'] for e in independent) if independent else None,
            changedFuture=sum(e['changedFuture'] for e in independent) if independent else None)
    db.close()
    return studies


def study(root):
    base,_=grade(root/'priced',True,dataset=corpus)
    active,a=grade(root/'probe',True,dataset=corpus,policy_version=base_policy+'/major-probe.v1',adapt=probe)
    restored,b=grade(root/'resumed',True,dataset=corpus,policy_version=base_policy+'/major-probe.v1',adapt=probe)
    assert a==b
    pairs=forks(root/'probe')
    comparisons={}
    for provider in base:
        before,after=base[provider],active[provider]
        total=lambda v: sum(m['net'] for m in v.values())
        lifetime=total(after)-total(before)
        evaluation=after['evaluation']['net']-before['evaluation']['net']
        miss=before['evaluation']['skipWithAvailableExclusion']-after['evaluation']['skipWithAvailableExclusion']
        f=pairs[provider]
        passed=lifetime>0 and evaluation>0 and total(after)>0 and miss>0 and len(f['nonoverlapping'])>=3 and f['contentNet']>0
        comparisons[provider]=dict(pricedLifetime=total(before),probeLifetime=total(after),alwaysSkip=0,lifetimeGain=lifetime,
            evalGain=evaluation,fewerMissedWindows=miss,gate=passed)
    return dict(priced=base,probe=active,resumed=restored,restartChecked=len(a),comparison=comparisons,
        interventions=pairs,promote=all(c['gate'] for c in comparisons.values()))


if __name__=='__main__':
    if not __debug__: raise RuntimeError('assertions must be enabled')
    print(json.dumps(study(Path(sys.argv[1]) if len(sys.argv)>1 else here),indent=2))
