"""Paid-feedback interventions with a label-blind TypeScript actor and an independent scorer."""
import json
import subprocess
from grade_study import base, development, here, plan, record, slot, target, week
from diagnostics import receipts


def query(actor,w,facts,past,*,delivery_rows=None):
    observations = facts if delivery_rows is None else delivery_rows
    public = lambda candidates:[dict(name=n,version=v) for n,v in candidates]
    args = dict(at=w['at'],upstream=w['version'],candidates=public(w['candidates']),
        facts=[dict(receipt=r['id'],consumer=r['name'],consumerVersion=r['consumerVersion'],upstream=r['upstream'],hit=r['outcome']['hit'])
               for r in facts if r['outcome']['usable']],
        observations=[dict(receipt=r['id'],consumer=r['name'],retrieved=r['outcome']['retrieved'],adjudicable=r['outcome']['usable']) for r in observations],
        history=[dict(id=r['id'],at=r['at'],version=r['version'],chosen=r['choice'],predictions=r['predictions'],
                      candidates=public(r['candidates'])) for r in past])
    actor.stdin.write(json.dumps(args)+'\n')
    actor.stdin.flush()
    actual = json.loads(actor.stdout.readline())
    c,reason,f,dv,_,contract = plan(w,facts,past,'delivery-lag-info',delivery_rows=observations)
    assert (actual['chosen'],actual['reason'],actual['predictions'],actual['delivery']) == (c,reason,f,dv)
    assert actual['lag'] == target(w,facts)
    base.reference['compare_contract'](actual['allocation'],contract)
    return c,f,contract['available']


def event(actor,data,provider,windows,i,original,facts,past,*,until=None):
    start = windows[i]['at']
    end = start+8*week if until is None else until
    ordinary = plan(windows[i],facts,past,'delivery-lag')[0]
    paths = {}
    for arm in ('visible','masked','noBonusAtOrigin','waitAtOrigin'):
        seen = list(facts)
        history = list(past)
        trace = []
        for j,w in enumerate(windows[i:]):
            if w['at'] > end:
                break
            d = original[provider,w['at']]
            choice,f,available = query(actor,w,seen,history)
            if not j or arm == 'visible':
                assert choice == d['chosenModel'] and f == d['predictions'] and available == d['context']['allocation']['available']
            if not j and arm == 'noBonusAtOrigin':
                choice = ordinary
            elif not j and arm == 'waitAtOrigin':
                choice = base.skip
            rid = d['id'] if arm == 'visible' or (j == 0 and choice == d['chosenModel']) else f'{arm}.{w["at"]}'
            status = None
            gain = 0.
            if choice != base.skip:
                row = record(data,provider,w,choice,rid)
                status = row['outcome']['status']
                gain = row['outcome']['hit']-base.price
                if j or arm != 'masked':
                    seen.append(row)
            history.append(slot(w,choice,f,rid))
            trace.append(dict(at=w['at'],chosen=choice,predictions=f,available=available,status=status,gain=gain))
        paths[arm] = dict(trace=trace,net=sum(r['gain'] for r in trace),future=sum(r['gain'] for r in trace[1:]))
    return dict(at=start,until=end,receipt=original[provider,start]['id'],complete=end <= data['streams'][provider][-1]['at'],
        bonusInduced=ordinary != original[provider,start]['chosenModel'],contentGain=paths['visible']['future']-paths['masked']['future'],
        vsNoBonus=paths['visible']['net']-paths['noBonusAtOrigin']['net'],vsWait=paths['visible']['net']-paths['waitAtOrigin']['net'],
        paths=paths)


def evaluate(root,panel):
    data = base.read_corpus(here if panel == 'primary' else development)
    original = receipts(root,'active')
    out = {}
    with subprocess.Popen(['node','--import','tsx',str(here/'actor.mjs')],cwd=here.parents[3],
                          stdin=subprocess.PIPE,stdout=subprocess.PIPE,encoding='utf8') as actor:
        try:
            for p,stream in data['streams'].items():
                windows = [w for w in stream if w['candidates']]
                seen,past,events,selected = [],[],[],[]
                for i,w in enumerate(windows):
                    d = original[p,w['at']]
                    name = d['chosenModel']
                    if name != base.skip:
                        if w['at'] > base.split:
                            e = event(actor,data,p,windows,i,original,seen,past)
                            events.append(e)
                            if e['complete'] and (not selected or e['at'] > selected[-1]['until']):
                                selected.append(e)
                        seen.append(record(data,p,w,name,d['id']))
                    past.append(slot(w,name,d['predictions'],d['id']))
                out[p] = dict(events=events,nonOverlapping=[e['receipt'] for e in selected],
                    independentContentGain=sum(e['contentGain'] for e in selected) if selected else None,
                    independentVsWait=sum(e['vsWait'] for e in selected) if selected else None)
        finally:
            actor.stdin.close()
        assert actor.wait(timeout=10) == 0
    return out
