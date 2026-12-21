"""Reconstruct forecasts and information values from original paid prefixes."""
import math
from pathlib import Path
import sys

here = Path(__file__).resolve().parent
development = here.parent/'phase3-batch102'
sys.path.insert(0, str(development))
import score as scoped
base = scoped.base
week = 604800000
arms = {'scope':'delivery-major', 'posterior':'delivery-lag', 'active':'delivery-lag-info', 'resumed':'delivery-lag-info'}


def slate(upstream, candidates):
    return {name: int(version.split('.')[0]) < int(upstream.split('.')[0]) for name, version in candidates}


def target(w, visible):
    candidates = {}
    for n, behind in slate(w['version'], w['candidates']).items():
        eligible = [r for r in visible if r['name'] == n and r['outcome']['usable'] and scoped.line(r.get('consumerVersion')) is not None
                    and (int(scoped.line(r['consumerVersion'])) < int(scoped.line(r['upstream']))) == behind]
        hits = sum(r['outcome']['hit'] for r in eligible)
        candidates[n] = dict(behind=behind, observed=len(eligible), hits=hits, sources=[r['id'] for r in eligible],
                             probability=(1+hits)/((2 if behind else 10)+len(eligible)))
    return dict(version='paid-major-lag.v1', candidates=candidates)


def price_sample(w, past, posterior, forecasts, contract):
    current = slate(w['version'], w['candidates'])
    at = w['at']
    weeks = min(24,(at-past[0]['at'])//week) if past else 0
    matches = sum(slate(r['version'],r['candidates']) == current for r in past if r['at'] >= at-24*week)
    repeat = 1-(1-matches/weeks)**contract['weeksLeft'] if weeks else 0.
    future_price = base.price+contract['nextMarginalCost']
    bonuses = {}
    for name, item in posterior['candidates'].items():
        p = item['probability']
        delivery = forecasts[name]/p
        mass = item['observed']+(2 if item['behind'] else 10)
        after_hit = (item['hits']+2)/(mass+1)*delivery
        after_miss = (item['hits']+1)/(mass+1)*delivery
        outside = max([future_price]+[v for n,v in forecasts.items() if n not in (base.skip,name)])
        # The expected gain is the weighted advantage of changing the next action.
        if forecasts[name] >= outside:
            gain = (1-p)*max(0,outside-after_miss)+p*max(0,outside-after_hit)
        else:
            gain = p*max(0,after_hit-outside)+(1-p)*max(0,after_miss-outside)
        bonuses[name] = repeat*delivery*gain if contract['available'] >= 2 else 0.
    return dict(version='one-repeat.v1',sampleWeeks=weeks,matchedWeeks=matches,repeatProbability=repeat,
                futurePrice=future_price,bonuses=bonuses)


def plan(w, rows, past, mode, control='full', training=False, *, delivery_rows=None):
    if mode == 'delivery-major':
        return scoped.plan(w,rows,past,mode,control,training)
    posterior = target(w,base.visible_rows(rows,control))
    cond = {base.skip:0, **{n:v['probability'] for n,v in posterior['candidates'].items()}}
    c,why,f,dv,_,contract = base.plan(w,rows,past,mode,control,target_model=lambda *_:cond,delivery_rows=delivery_rows)
    if mode == 'delivery-lag-info':
        info = price_sample(w,past,posterior,f,contract)
        contract['bonuses'] = info['bonuses']
        if contract['available']:
            names = sorted(info['bonuses'])
            bids = {n:f[n]+info['bonuses'][n]-base.price for n in names}
            best = names[0]
            for name in names[1:]:
                if bids[name] > bids[best]+1e-12:
                    best = name
            c = best if bids[best] > 1e-12 and bids[best]+1e-12 >= contract['marginalCost'] else base.skip
            why = contract['baseReason'] if c == contract['baseChoice'] else ('reserve-for-later' if c == base.skip else 'decision-information-value')
    return c,why,f,dv,cond,contract


def check(w, rows, past, d):
    ctx = d['context']
    if ctx.get('scope'):
        scoped.check_scope(w,rows,past,d)
        return
    post = target(w,rows)
    assert ctx['lag'] == post, 'posterior source or paid counts do not match'
    if d['policyVersion'].endswith('/delivery-lag'):
        assert 'information' not in ctx
        return
    expected = price_sample(w,past,post,d['predictions'],ctx['allocation'])
    actual = ctx['information']
    assert expected.keys() == actual.keys()
    assert all(expected[k] == actual[k] for k in ('version','sampleWeeks','matchedWeeks')), 'recurrence prefix differs'
    for k in ('repeatProbability','futurePrice'):
        assert math.isclose(expected[k],actual[k],abs_tol=1e-12)
    assert actual['bonuses'].keys() == expected['bonuses'].keys()
    assert all(math.isclose(v,actual['bonuses'][n],abs_tol=1e-12) for n,v in expected['bonuses'].items())
    ordinary = plan(w,rows,past,'delivery-lag')[0]
    if w['at'] > base.split:
        return dict(at=w['at'],receipt=d['id'],action=d['chosenModel'],noBonusAtSamePrefix=ordinary,
                    different=d['chosenModel'] != ordinary,positiveBonus=any(v > 1e-12 for v in expected['bonuses'].values()))


def record(data, provider, w, name, rid):
    _,outcome = base.label(data,provider,w,name)
    return dict(id=rid,at=w['at'],name=name,consumerVersion=dict(w['candidates'])[name],upstream=w['version'],outcome=outcome)


def slot(w, name, forecasts, rid):
    return dict(at=w['at'],candidates=w['candidates'],version=w['version'],choice=name,predictions=forecasts,id=rid)


def controls(data, provider, control):
    rows, past, trace = [], [], []
    metrics = {}
    for w in data['streams'][provider]:
        if not w['candidates']:
            continue
        rid = 'branch.'+str(w['at'])
        static = control in ('skip','public')
        if static:
            start = base.period(w['at'])
            available = 2-sum(r['choice'] != base.skip for r in past if r['at'] >= start)
            lagged = (n for n,b in slate(w['version'],w['candidates']).items() if b)
            c = min(lagged,default=base.skip) if control == 'public' and available else base.skip
            f = {}
        else:
            c,_,f,_,_,contract = plan(w,rows,past,'delivery-lag-info',control)
            available = contract['available']
        phase = 'training' if w['at'] <= base.split else 'evaluation'
        m = metrics.setdefault(phase,dict(reads=0,alerts=0,net=0.))
        status = None
        if c != base.skip:
            row = record(data,provider,w,c,rid)
            if not static:
                rows.append(row)
            status = row['outcome']['status']
            m['reads'] += 1
            m['alerts'] += row['outcome']['hit']
            m['net'] += row['outcome']['hit']-base.price
        past.append(slot(w,c,f,rid))
        trace.append([w['at'],c,f,available,status])
    return metrics,trace


def evaluate(root,panel):
    data = base.read_corpus(here if panel == 'primary' else development)
    metrics,events,signatures = {},{},{}
    for arm,mode in arms.items():
        metrics[arm],events[arm],signatures[arm] = base.audit(root,data,arm,mode=mode,planner=plan,decision_check=check)
    assert signatures['active'] == signatures['resumed']
    ablation,comparisons = {},{}
    for p in data['streams']:
        ablation[p] = {}
        for control in ('full','frozen','reset','shuffled','public','skip'):
            result,trace = controls(data,p,control)
            ablation[p][control] = result
            if control == 'full':
                assert trace == [[v[0],v[1],v[3],v[4],v[5]] for v in signatures['active'][p]]
                assert all(metrics['active'][p][s][k] == value for s,r in result.items() for k,value in r.items())
        net = lambda a:metrics[a][p]['evaluation']['net']
        sums = lambda m:sum(r['net'] for r in m.values())
        e = events['active'][p]
        comparisons[p] = dict(heldoutVsPosterior=net('active')-net('posterior'),
            heldoutVsFrozen=net('active')-ablation[p]['frozen']['evaluation']['net'],
            heldoutVsPublic=net('active')-ablation[p]['public']['evaluation']['net'],heldoutVsSkip=net('active'),
            lifetimeVsPublic=sums(metrics['active'][p])-sums(ablation[p]['public']),
            lifetimeVsSkip=sums(metrics['active'][p]),lifetimeVsScope=sums(metrics['active'][p])-sums(metrics['scope'][p]),
            positiveBonusWindows=sum(r['positiveBonus'] for r in e),changedActionWindows=sum(r['different'] for r in e))
    return dict(scores=metrics,controls=ablation,comparison=comparisons),events['active'],signatures
