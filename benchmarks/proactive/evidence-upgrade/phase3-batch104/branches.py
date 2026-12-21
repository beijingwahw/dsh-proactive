"""Independent full-horizon trajectories from every original discovery purchase."""
import json
import subprocess
from study import base,corpus_for,discover,forecasts,here,old,ordinary,receipts


def decide(actor,w,rows,past,*,hidden_declaration=None):
    pin_rows = [r for r in rows if r['id'] != hidden_declaration]
    args = dict(at=w['at'],upstream=w['version'],candidates=[dict(name=n,version=v) for n,v in w['candidates']],
        facts=[dict(receipt=r['id'],consumer=r['name'],consumerVersion=r['consumerVersion'],upstream=r['upstream'],
                    hit=r['outcome']['hit']) for r in rows if r['outcome']['usable']],
        pinFacts=[dict(receipt=r['id'],consumer=r['name'],consumerVersion=r['consumerVersion'],range=r['outcome']['declaration'])
                  for r in pin_rows if r['outcome']['usable']],
        observations=[dict(receipt=r['id'],consumer=r['name'],retrieved=r['outcome']['retrieved'],adjudicable=r['outcome']['usable']) for r in rows],
        history=[dict(id=r['id'],at=r['at'],version=r['version'],chosen=r['choice'],predictions=r['predictions']) for r in past])
    actor.stdin.write(json.dumps(args)+'\n')
    actor.stdin.flush()
    d = json.loads(actor.stdout.readline())
    c,_,f,dv,_,contract = ordinary(w,rows,past,'delivery-pin-probe','full',pin_rows=pin_rows)
    discovery = discover(w,past,contract['available'],c)
    _,lag,pin = forecasts(w,rows,'delivery-pin-probe',pin_rows=pin_rows)
    assert (d['choice'],d['predictions'],d['delivery'],d['pin'],d['lag'],d['discovery']) == (discovery['probe'] or c,f,dv,pin,lag,discovery)
    base.reference['compare_contract'](d['allocation'],contract)
    return d


def follow(actor,data,p,windows,i,original,paid,slots,*,verdict_only=False):
    start = windows[i]['at']
    paths = {}
    for treatment in (('verdictOnly',) if verdict_only else ('visible','masked','wait')):
        rows,past,trace = list(paid),list(slots),[]
        for j,w in enumerate(windows[i:]):
            hidden = original[p,start]['id'] if treatment == 'verdictOnly' else None
            d = decide(actor,w,rows,past,hidden_declaration=hidden)
            baseline = original[p,w['at']]
            if j == 0 or treatment == 'visible':
                assert d['choice'] == baseline['chosenModel'] and d['predictions'] == baseline['predictions']
                for field in ('lag','pin','discovery','delivery'):
                    assert d[field] == baseline['context'][field]
            c = base.skip if j == 0 and treatment == 'wait' else d['choice']
            rid = baseline['id'] if treatment == 'visible' or (j == 0 and c != base.skip) else f'{treatment}.{w["at"]}'
            status,gain = None,0.
            if c != base.skip:
                r = old.record(data,p,w,c,rid)
                status = r['outcome']['status']
                gain = r['outcome']['hit']-base.price
                if j or treatment != 'masked':
                    rows.append(r)
            past.append(old.slot(w,c,d['predictions'],rid))
            trace.append(dict(at=w['at'],choice=c,status=status,gain=gain,available=d['allocation']['available'],probe=d['discovery']['probe']))
        paths[treatment] = dict(trace=trace,net=sum(t['gain'] for t in trace),future=sum(t['gain'] for t in trace[1:]))
    if verdict_only:
        return dict(at=start,receipt=original[p,start]['id'],**paths['verdictOnly'])
    return dict(at=start,receipt=original[p,start]['id'],paths=paths,contentGain=paths['visible']['future']-paths['masked']['future'],
                netVsWait=paths['visible']['net']-paths['wait']['net'],laterOffers=len(paths['visible']['trace'])-1)


def evaluate(root,panel,*,verdict_only=False):
    data = corpus_for(panel)
    original = receipts(root,'pin-probe')
    result = {}
    with subprocess.Popen(['node','--import','tsx',str(here/'actor.mjs')],cwd=here.parents[3],stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE,encoding='utf8') as actor:
        try:
            for p,ws in data['streams'].items():
                windows = [w for w in ws if w['candidates']]
                paid,past,events = [],[],[]
                for i,w in enumerate(windows):
                    d = original[p,w['at']]
                    if d['context']['discovery']['probe']:
                        events.append(follow(actor,data,p,windows,i,original,paid,past,verdict_only=verdict_only))
                    if d['chosenModel'] != base.skip:
                        paid.append(old.record(data,p,w,d['chosenModel'],d['id']))
                    past.append(old.slot(w,d['chosenModel'],d['predictions'],d['id']))
                result[p] = events
        finally:
            actor.stdin.close()
        assert actor.wait(timeout=10) == 0
    return result
