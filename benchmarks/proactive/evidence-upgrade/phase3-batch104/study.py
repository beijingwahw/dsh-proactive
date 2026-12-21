"""Independent conditional forecasts, physical commitments and fixed-calendar outcomes."""
from pathlib import Path
import sys

here = Path(__file__).resolve().parent
previous = here.parent/'phase3-batch103'
sys.path.insert(0,str(previous))
import grade_study as old
from diagnostics import receipts
base = old.base
modes = {'lag':'delivery-lag','lag-probe':'delivery-lag-probe','pin':'delivery-pin',
         'pin-probe':'delivery-pin-probe','resumed':'delivery-pin-probe'}


def corpus_for(panel):
    directories = {'primary':here,'development':previous,'replication':here/'replication'}
    return base.read_corpus(directories[panel])


def forecasts(w,visible,mode,*,pin_rows=None):
    lag = old.target(w,visible)
    pin = {}
    conditional = {base.skip:0}
    for name,version in w['candidates']:
        prob = lag['candidates'][name]['probability']
        if 'pin' in mode:
            source_rows = visible if pin_rows is None else pin_rows
            sources = [[r['id'],r['outcome']['declaration'] == r['consumerVersion']] for r in source_rows if
                       r['name'] == name and r['outcome']['usable'] and old.scoped.line(r.get('consumerVersion')) == old.scoped.line(version)]
            weight = sum(matches for _,matches in sources)/(2+len(sources))
            prob = weight*int(version != w['version'])+(1-weight)*prob
            pin[name] = dict(sources=sources,weight=weight,conditionalHit=prob)
        conditional[name] = prob
    return conditional,lag,dict(version='self-pin.v1',candidates=pin) if 'pin' in mode else None


def discover(w,past,available,priced):
    names = dict(w['candidates'])
    first = dict.fromkeys(names)
    for s in past:
        n = s['choice']
        if n in first and first[n] is None:
            first[n] = s['id']
    eligible = sorted(n for n,v in names.items() if first[n] is None and
                      v != w['version'] and v.split('.')[0] == w['version'].split('.')[0])
    return dict(version='revision-discovery.v1',pricedChoice=priced,firstChoices=first,
                probe=eligible[0] if eligible and available >= 2 and priced == base.skip else None)


def ordinary(w,rows,past,mode,control,*,pin_rows=None):
    cond,_,_ = forecasts(w,base.visible_rows(rows,control),mode,pin_rows=pin_rows)
    return base.plan(w,rows,past,mode,control,target_model=lambda *_:cond)


def plan(w,rows,past,mode,control='full',training=False):
    c,why,f,dv,cond,contract = ordinary(w,rows,past,mode,control)
    if mode.endswith('-probe'):
        probe = discover(w,past,contract['available'],c)['probe']
        if probe:
            c,why = probe,'revision-discovery'
    return c,why,f,dv,cond,contract


def check(w,rows,past,d):
    mode = d['policyVersion'].split('/')[-1]
    _,lag,pin = forecasts(w,rows,mode)
    ctx = d['context']
    assert ctx['lag'] == lag
    assert ctx.get('pin') == pin, 'pin transport source or weight disagrees with purchased declarations'
    discovery = None
    if mode.endswith('-probe'):
        priced = ordinary(w,rows,past,mode,'full')[0]
        discovery = discover(w,past,ctx['allocation']['available'],priced)
    assert ctx.get('discovery') == discovery, 'first commitment or discovery choice disagrees'
    if discovery and discovery['probe']:
        return dict(receipt=d['id'],at=w['at'],probe=discovery['probe'])


def simulate(data,p,control):
    past,rows,trace = [],[],[]
    metrics = {}
    for w in data['streams'][p]:
        if not w['candidates']:
            continue
        at = w['at']
        if control in ('skip','mismatch'):
            available = 2-sum(s['choice'] != base.skip for s in past if s['at'] >= base.period(at))
            unequal = [n for n,v in w['candidates'] if v != w['version']]
            c = min(unequal) if control == 'mismatch' and available and unequal else base.skip
            f = {}
        else:
            c,_,f,_,_,contract = plan(w,rows,past,modes['pin-probe'],control)
            available = contract['available']
        section = 'training' if at <= base.split else 'evaluation'
        m = metrics.setdefault(section,dict(reads=0,alerts=0,net=0.))
        rid = f'simulation.{at}'
        status = None
        if c != base.skip:
            assert available > 0
            row = old.record(data,p,w,c,rid)
            if control not in ('skip','mismatch'):
                rows.append(row)
            status = row['outcome']['status']
            m['reads'] += 1
            m['alerts'] += row['outcome']['hit']
            m['net'] += row['outcome']['hit']-base.price
        trace.append([at,c,f,available,status])
        past.append(old.slot(w,c,f,rid))
    return metrics,trace


def evaluate(root,panel):
    data = corpus_for(panel)
    scores,events,signatures = {},{},{}
    for arm,mode in modes.items():
        scores[arm],events[arm],signatures[arm] = base.audit(root,data,arm,mode=mode,planner=plan,decision_check=check)
    assert signatures['resumed'] == signatures['pin-probe']
    controls,comparisons = {},{}
    for p in data['streams']:
        controls[p] = {}
        for control in ('full','frozen','reset','shuffled','skip','mismatch'):
            metrics,trace = simulate(data,p,control)
            if control == 'full':
                assert trace == [[r[0],r[1],r[3],r[4],r[5]] for r in signatures['pin-probe'][p]]
                assert all(scores['pin-probe'][p][phase][k] == v for phase,m in metrics.items() for k,v in m.items())
            controls[p][control] = metrics
        ev = lambda arm:scores[arm][p]['evaluation']['net']
        total = lambda m:sum(r['net'] for r in m.values())
        life = lambda arm:total(scores[arm][p])
        comparisons[p] = dict(skillGain=ev('pin-probe')-ev('lag-probe'),discoveryGain=ev('pin-probe')-ev('pin'),
            lifetimeSkill=life('pin-probe')-life('lag-probe'),lifetimeDiscovery=life('pin-probe')-life('pin'),
            lifetimeVsSkip=life('pin-probe'),lifetimeVsMismatch=life('pin-probe')-total(controls[p]['mismatch']),
            heldoutVsFrozen=ev('pin-probe')-controls[p]['frozen']['evaluation']['net'])
    return dict(scores=scores,controls=controls,comparison=comparisons),events['pin-probe'],signatures
