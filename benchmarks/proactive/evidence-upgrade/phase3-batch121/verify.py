"""Recompute stopping, action laws, physical outcomes and attribution from frozen receipts."""
from base64 import b64decode, b64encode
from collections import Counter
import gzip
import importlib.util
import json
from math import isfinite
from pathlib import Path
import sys

from register import HERE, OLD, inputs, ARMS
from fractions import Fraction
PROTOCOL='79a639f5ce73ae740833eef7277c2615492b2c316d1b745a9759f2ddd0f04712'
REPO = HERE.parents[3]
# Reuse the prior independent file, sampling, audit-chain and calibration contracts.
base = importlib.util.spec_from_file_location('b106', HERE.parent/'phase3-batch106/verify.py')
prior = importlib.util.module_from_spec(base)
base.loader.exec_module(prior)
check, sha, SCOPES = prior.check, prior.sha, prior.SCOPES
advance, update, predict = prior.advance, prior.update, prior.predict
digests, check_learning, check_ledger = prior.digests, prior.check_learning, prior.check_ledger
acquisition, action, aggregate = prior.acquisition, prior.action, prior.aggregate
INPUTS = 'fe0371db315ff5035b483107853a225e62568675386bb0c6bc14da4b4729994c'
original_path=sys.path.copy()
sys.path.append(str(HERE.parent/'phase3-batch111'))
from oracle import step, law, GRID, initial, project, condition, forecast
sys.path[:] = original_path



def version(arm):
    return 'tracking-task-evidence.v1'


def serialize(v,states):
    return {k:dict(mass=list(mass),successes=wins,failures=misses,weight=weight)
            for k,(mass,wins,misses,weight) in states.items()}


def revision(i, values):
    return {s:b64encode(json.dumps(dict(schema='config.v1', revision=i, value=values[j] if i else 1,
        unit='ms'), separators=(',',':')).encode()).decode() for j,s in enumerate(SCOPES)}


AUDITS={'targeted':'audit-mixture.v1','uniform':'audit-uniform-viable.v1'}


def audit_quote(p,q,case,i,rows,arm):
    prev=rows[i-1]
    version=AUDITS[arm]
    h=24-i
    probs=p['behaviorProbabilities']
    j=max(SCOPES,key=probs.get)
    alt=SCOPES[1-SCOPES.index(j)]
    key='inspect:'+j
    now=sum(p['predictions'][s]*probs[s] for s in SCOPES)
    selected=prev['decision']['chosenModel']
    y=case['values'][i-1][SCOPES.index(selected)]
    cell=('stay' if j==selected else 'switch')+('-hit' if 0<=y<=1000 else '-miss')
    offer=dict(version=version,remainingTasks=h,preferred=j,cell=cell,returnBoundClaimed=False,
        previousDecisionId=prev['decision']['id'])
    assert q['context']['assumption']=='single stopping time, frozen target, shared action draws, stable revisions, timely verification'
    forecast,gain=price(offer,arm,h,now,p,j,alt)
    pending=not any(t['information']['decision']['context']['auditOffer']['proposal'] for t in rows[8:i])
    proposal=pending and gain>1e-12
    # Construct the distribution over the remaining stopping outcomes.
    mass=[1]*(h+1)
    if pending and arm=='targeted':mass[0 if proposal else -1]+=3*17
    cut=GRID*mass[0]//sum(mass)
    offer.update(reason='sample',pending=pending,proposal=proposal,cut=cut)
    u=case['draws'][i][2]
    assert q['context']['randomization']==dict(method='host-uniform-48.v1',sourceId='audit-draws',numerator=u)
    assert type(q['context']['randomization']['numerator']) is int
    got=q['context']['auditOffer']
    assert got['pending'] is pending and got['proposal'] is proposal
    assert type(got['cut']) is int and got['cut']==cut
    probability=cut/GRID
    action=key if u<cut else 'none'
    check(q['context']['auditOffer'],offer)
    assert q['context']['auditOffer']['returnBoundClaimed'] is False
    check(q['context']['predictedGain'],{'none':0.,key:gain})
    check(q['predictions'],{'none':now,key:now+forecast})
    assert q['candidates']==['none',key] and q['chosenModel']==action
    assert q['behaviorProbabilities']=={'none':1-probability,key:probability}
    return action,max(0.,gain)

def derive_suffix(arm,case,t,records,cond,raw,origin,refActions):
    if origin is None or t<20:return
    r=records[origin]
    actual=r['decision']['chosenModel']
    ref=refActions[origin]
    if ref==actual or not r['verdict']['goalAchieved']:return
    assert r['information']['observation']['qualifies'] is False
    # Replay only acquired feedback. Hypothetical histories are kept separate.
    def probs(extra=False):
        states={s:project(initial) for s in SCOPES}
        for i in range(t):
            seen={refActions[i]}
            if i==origin and extra:seen.add(actual)
            labels={s:int(0<=case['values'][i][SCOPES.index(s)]<=1000) for s in seen}
            states={s:step(m,labels.get(s)) for s,m in states.items()}
        return {s:forecast(m) for s,m in states.items()}
    def rank(z):return SCOPES[int(law(*(raw[s]*z[s] for s in SCOPES))[1]>.5)]
    base=probs()
    check(base,cond)
    rich=probs(extra=True)
    follow=[records[i]['decision']['id'] for i in range(origin+1,t) if refActions[i]==actual]
    out=dict(version=AUDITS[arm],source=r['information']['decision']['id'],rescue=r['decision']['id'],
        scope=actual,followUps=follow,referencePreferred=rank(base),extraPreferred=rank(rich),
        conditional=rich[actual],reason='use',applied=True,assumedSuccess=None,priorDecisionId=None,protectedPreferred=None)
    from game import audit
    proof=audit(records,case,origin,t,refActions)
    out['viability']=proof
    if out['extraPreferred'] not in proof['safe']:
        preferred,=proof['safe']
        out.update(reason='protect',applied=False,protectedPreferred=preferred)
    if out['applied']:cond[actual]=rich[actual]
    return out


def score(spec, case, arm, trace):
    assert trace['protocol'] == PROTOCOL and trace['inputs'] == INPUTS
    assert trace['key'] == case['key'] and trace['arm'] == arm
    assert trace['node'].startswith(('v24.','v22.'))
    state = trace['state']
    assert arm in ARMS and 'transform' not in trace
    rule=AUDITS[arm]
    mode='full'
    origin=None
    refActions=[]
    info='value'
    memory = dict(version=version(arm), halfLifeTasks=8)
    config = dict(tenantId='task-series', scopes=SCOPES, seed=5931, mode=mode, objective='valid-config',
        forecast='task-window', information=info, trainingInformation='none', informationBudget=1,
        conditionalMemory=memory, actionSampling='epsilon-uniform-48.v1',
        actionEntropy=dict(method='host-uniform-48.v1', sourceId='common-draws'))
    config['informationEntropy']=dict(method='host-uniform-48.v1',sourceId='audit-draws')
    config['acquisitionRule'] = rule
    assert state['config'] == config
    assert len(state['records']) == len(trace['receipts']) == len(trace['meters']) == 24
    assert state['initial'] == revision(0, None)
    verify, used = check_ledger(state, trace)
    ids, reads, history, events = set(), 1, [], []
    totals = {'train': Counter(), 'eval': Counter()}
    last = dict(user=0, system=0, wall=0.)
    base = state['initial']
    misses, queries, choices = [], [], []
    costs = spec['costs']
    for i, r in enumerate(state['records']):
        train = i < 8
        phase, task, start = 'train' if train else 'eval', 'window-'+str(i), 10000+i*3000
        end = start+1000
        policy = 'none' if train else info
        if i == 0:
            history, events, tick = [], [], 0
            masses = {s:initial for s in SCOPES}
        masses = {s: project(m) for s, m in masses.items()}
        tick += 1
        observed = {}
        clock = start
        expected_task = dict(id=task, phase=phase, windowStart=start, windowEnd=end, deadlineAt=end+1000)
        if not train:
            expected_task['remainingTasks'] = 24-i
        assert r['task'] == expected_task and r['applied'] and r['baseline'] == base
        orig = trace['receipts'][i]
        p, q = json.loads(orig['admission'])
        a = json.loads(orig['action'])
        assert (p, q, a) == (r['priorDecision'], r['information']['decision'], r['decision'])
        for d in (p, q, a):
            assert d['nodeId'] == task and d['at'] == (end if d is a else start)
            assert d['id'] not in ids and memory['version'] in d['policyVersion']
            ids.add(d['id'])
            assert d['budget'] == dict(tokens=0, cost=None, wallClockMs=2000)
            assert d['context']['resourceBudget'] == dict(modelTokens=0, unit='work-credit',
                total=2.6 if reads else 2.2, actionAttempts=1, informationAttempts=int(reads > 0))
            assert d['context']['informationAllowance'] == dict(version='file-information-budget.v1',
                limit=1, spent=1-reads, remaining=reads)
        # Bind the complete version, including the actual training mode
        # and feedback path. A valid substring alone is insufficient.
        suffix='/query-budget.1'
        suffix+='/entropy.audit-draws'
        suffix+='/'+version(arm)+'/half-life.8'
        suffix+='/epsilon-uniform-48.v1/action-entropy.common-draws'
        acquisition_version='/'+rule
        acquisition_version+='/audit-model.'+weights()['digest']
        acting_mode=mode
        action_version=acquisition_version
        assert p['policyVersion']==a['policyVersion']==(
            'valid-config-change.v1/'+acting_mode+action_version+'/task-window.v1'+suffix)
        assert q['policyVersion']=='file-information.v1/'+policy+acquisition_version+suffix
        assert p['taskType']==a['taskType']=='verified-file-change'
        assert q['taskType']=='file-information-choice' and q['context']['unit']=='work-credit'
        assert 'response' not in p['context'] and 'response' not in q['context']
        ctx=p['context']
        assert ctx['informationPolicy']==a['context']['informationPolicy']==policy
        for key in ('conditionalEvidence','conditionalPredictions','conditionalMemory','rawPredictions'):
            assert a['context'][key]==ctx[key]
        assert 'actionLawSource' not in a['context']
        if not train:
            assert ctx['acquisitionRule']==config['acquisitionRule']
            assert ctx['nextTaskAt'] == (start+3000 if i<23 else None)
            assert ctx['remainingTasks'] == 24-i
        assert ctx['baselineDigests'] == digests(base) and ctx['conditionalMemory'] == memory
        assert q['context']['parentDecisionId'] == a['context']['priorDecisionId'] == p['id']
        assert q['context']['priorPredictions']==p['predictions'] and q['context']['quotedCost']==.4
        assert a['context']['informationDecisionId'] == q['id']
        check(ctx['conditionalEvidence'], dict(**memory, arms=serialize(version(arm),masses), tick=tick, taskAt=clock, observed=observed))
        n = i
        raw = {s:(1+n)/(2+n) for s in SCOPES}
        assert ctx['windowForecast']['samples'] == {s:n for s in SCOPES}
        assert ctx['rawPredictions'] == raw
        cond = {s: forecast(m) for s,m in masses.items()}
        decision=derive_suffix(arm,case,i,trace['state']['records'][:i],cond,raw,origin,refActions)
        for d in (p,a):
            if decision is None:assert 'suffix' not in d['context']
            else:
                assert decision['applied'] is d['context']['suffix']['applied']
                check(d['context']['suffix'],decision)
        assert all('readReview' not in d['context'] for d in (p,a))
        check(ctx['conditionalPredictions'], cond)
        assert 'temporalPlan' not in q['context']
        for d in (p,a):
            assert 'temporalGoal' not in d['context'] and 'jointGoal' not in d['context']
        check(p['predictions'], {s:raw[s]*cond[s] for s in SCOPES})
        # Original binary64 values decide ties. Check forecasts above with
        # independent matrix algebra before using this captured rounding.
        nets = {s:10*x-.2-.1-1-.4-.5*(1-x) for s,x in p['predictions'].items()}
        check(ctx['expectedNetValue'], nets)
        best=decision['protectedPreferred'] if decision and not decision['applied'] else max(SCOPES,key=nets.get)
        action(p, case['draws'][i][0], best, 'prior')
        assert 'stopping' not in q['context']
        assert 'jointPlan' not in q['context']
        assert 'futureLabel' not in q['context']
        available=not train and reads>0
        assert 'referencePlan' not in q['context']
        assert ('auditOffer' in q['context'])==available
        assert ('randomization' in q['context'])==available
        if available:
            selected,gain=audit_quote(p,q,case,i,state['records'],arm)
        else:
            selected,gain=acquisition(p,policy,reads,False,history,q,24-i)
        if reads:
            history.append((q['id'], gain))
        files = revision(i+1, case['values'][i])
        assert r['observation']['files'] == files and r['observation']['at'] == end
        truth = {s: 0 <= json.loads(b64decode(files[s]))['value'] <= 1000 and base[s] != files[s] for s in SCOPES}
        paid = selected != 'none'
        assert r['information']['attempts'] == int(paid) and r['information']['policy'] == policy
        final, labels = dict(p['predictions']), {}
        observation = r['information'].get('observation')
        if paid:
            queries.append(i-8)
            reads -= 1
            scope = selected[8:]
            op = r['information']['operationId']
            assert json.loads(verify(op, task, q['id'], end, 'effect-confirmed', True)) == observation
            inspected = dict(scope=scope, digest=digests(files)[scope], at=end, qualifies=truth[scope])
            assert observation == dict(version='file-inspection.v1', taskId=task, decisionId=q['id'],
                operationId=op, bytes=files[scope], **inspected)
            assert a['context']['observedRevision'] == inspected
            final[scope] = int(truth[scope])
            labels[scope] = 'verified-observation'
            best = max(SCOPES, key=final.get)
        else:
            assert observation is None and a['context']['observedRevision'] is None
        check(a['predictions'],final)
        check(a['context']['expectedNetValue'],{s:10.5*x-2.2-.4*paid for s,x in final.items()})
        chosen = action(a, case['draws'][i][1], best, 'action')
        control=chosen
        if paid:
            origin=i
            control=SCOPES[int(case['draws'][i][1]>=int(p['behaviorProbabilities']['s0']*GRID))]
            assert a['context']['referenceAction']==dict(version='coupled-action.v1',
                scope=control,priorId=p['id'],rule=rule)
            assert chosen==control or (scope==control and not truth[scope])
        else:
            assert 'referenceAction' not in a['context']
        refActions.append(control)
        assert 'response' not in a['context']
        ok=truth[chosen]
        op = r['operationId']
        manifest = verify(op, task, a['id'], end, 'goal-verified' if ok else 'tool-completed')
        assert manifest == r['observation']['artifact']
        assert json.loads(manifest) == dict(version='valid-config-change.v1', taskId=task, decisionId=a['id'],
            operationId=op, scope=chosen, digest=digests(files)[chosen])
        v = r['verdict']
        assert v['goalAchieved'] is ok and v['accepted'] == truth and v['conditionalEligible']
        assert set(v['changed'])==set(SCOPES) and all(y is True for y in v['changed'].values())
        assert v['status'] == ('goal-achieved' if ok else 'goal-not-achieved')
        if not train:
            choices.append(int(chosen[-1]))
            if not ok:
                misses.append(i-8)
        labels[chosen] = 'verified-goal'
        for scope, kind in labels.items():
            target = scope
            y = truth[scope]
            if target==control:
                masses[target] = condition(masses[target],int(y))
                observed[target] = y
            did = p['id']+'/conditional-goal/'+target
            events.append(dict(taskId='decision:'+did, decisionId=did, success=y,
                forecastP=ctx['conditionalPredictions'][target], at=end,
                taskContext='file-goal-given-change', source='direct',
                evidenceKind=kind,
                contributors=[dict(agentId='model:'+target, success=y, tokens=0)]))
        base = files
        meter = trace['meters'][i]
        assert all(isfinite(meter[k]) and meter[k] >= last[k] for k in last)
        cpu = (meter['user']-last['user']+meter['system']-last['system'])/1000
        wall = meter['wall']-last['wall']
        last = meter
        work = (costs['plan'] + costs['logicalWait'] + costs['action'] + costs['verify'] +
                costs['miss']*(not ok) + costs['read']*paid)
        charge = work + cpu*costs['cpuMs'] + wall*costs['wallMs']
        check(v['costs']['total'], work)
        check(v['netValue'], costs['success']*ok-work)
        totals[phase].update(dict(actions=1, hits=int(ok), reads=int(paid), cpuMs=cpu, wallMs=wall,
            credits=charge, net=costs['success']*ok-charge, logicalNet=costs['success']*ok-work,
            brier=(final[chosen]-int(ok))**2,
            priorBrier=sum((p['predictions'][s]-truth[s])**2 for s in SCOPES)/2))
    assert len(used) == len(trace['artifacts'])
    check_learning(state['learner']['plasticity'], events)
    assert all(isinstance(v,dict) for v in state['learner']['conditionalMemory']['arms'].values())
    check(state['learner']['conditionalMemory'], dict(**memory, tick=tick, taskAt=clock, arms=serialize(version(arm),masses), observed=observed))
    for k, cap in spec['budget'].items():
        assert totals['train'][k] + totals['eval'][k] <= cap, (k, cap)
    return dict(**totals, misses=misses, queries=queries, choices=choices)
from functools import lru_cache

@lru_cache(1)
def weights():
    return json.loads((OLD/'model.json').read_bytes())

def price(offer,arm,h,now,p,j,alt):
    model=weights()
    table=model['table']
    variant='learned'
    row=next(r for r in table if r['cell']==offer['cell'])
    # Independent Bellman evaluation by integrating the tail above the
    # continuation value. No file outcome from this task is used.
    w=sum(x['weight'] for x in table)
    wait=0.
    for _ in range(h-1):
        wait+=sum(r['weight']*max(0.,10.5*r[variant]-.4-wait) for r in table)/w
    upper=(19*GRID//20-GRID//20)/GRID*min(1-p['predictions'][j],p['predictions'][alt])
    forecast=min(row[variant],upper)
    gain=10.5*forecast-.4
    assert 0<=now+forecast<=1.
    offer.update(forecast=forecast,upper=upper,buyGain=gain,waitOption=wait,modelDigest=model['digest'],
        rawForecast=row[variant],samples=row['count'],variant=variant,reason='buy' if gain>wait+1e-12 else 'wait',
        suffixWindows=4)
    return forecast,gain-wait


from estimate import view, path, diagnostics

def load_cases():
    raw=(HERE/'protocol.json').read_bytes()
    spec=json.loads(raw)
    data=(HERE/'inputs.json').read_bytes()
    assert sha(raw)==PROTOCOL and sha(data)==INPUTS
    assert inputs(spec['cases'])==(raw,data)
    bundle=json.loads(data)
    assert bundle['protocol']==PROTOCOL
    return spec,bundle['cases']


def filename(c,a):return c['key']+'-'+a+'.json.gz'


def single(args):
    spec,meta,case,arm=args
    fname=filename(case,arm)
    with gzip.open(HERE/'traces'/fname) as stream:trace=json.load(stream)
    scores=score(spec,case,arm,trace)
    decision=path(view(trace['state']['records']),arm)
    check(scores['eval']['logicalNet'],decision['logicalNet'])
    return dict(trace=fname,base=meta['base'],order=meta['order'],replicate=meta['replicate'],
        block=meta['block'],scores=scores,**decision)


def logged():
    from concurrent.futures import ProcessPoolExecutor
    spec,cases=load_cases()
    expected={filename(c,a) for c in cases for a in ARMS}
    assert {p.name for p in (HERE/'traces').iterdir()}==expected
    readings={}
    with ProcessPoolExecutor(max_workers=3) as pool:
        for arm in ARMS:
            rows=list(pool.map(single,[(spec,m,c,arm) for m,c in zip(spec['cases'],cases,strict=True)]))
            costs={p:aggregate([r['scores'] for r in rows],p) for p in ('train','eval')}
            readings[arm]=dict(support=diagnostics(rows),metered=costs,logs=rows)
    for r,s in zip(*(readings[a]['logs'] for a in ARMS),strict=True):
        assert r['base']==s['base'] and r['order']==s['order'] and r['replicate']==s['replicate']
        for k in ('hits','reads','brier','priorBrier','logicalNet'):
            assert r['scores']['train'][k]==s['scores']['train'][k]
    return dict(protocol=PROTOCOL,inputs=INPUTS,readings=readings)


def distribution(t,arm):
    # Full law on 17 stopping times, conditioning on exogenous revisions
    # and action tape. Do not replace the realised grid by a rational ideal.
    assert arm in ARMS and t in [*range(8,24),None]
    reach=Fraction(1)
    probs={}
    for i in range(8,24):
        extra=51 if arm=='targeted' and (t is None or t>=i) else 0
        p=Fraction(((1+(extra if t==i else 0))*GRID)//(25-i+extra),GRID)
        probs[i]=reach*p
        reach*=1-p
    probs[None]=reach
    assert sum(probs.values())==1 and min(probs.values())>0
    for i,p in probs.items():
        ideal=Fraction(1,17) if arm=='uniform' else Fraction(52 if i==t else 1,68)
        assert abs(p-ideal)<Fraction(17,GRID)
    return probs


def replay(meta,arm,binding):
    name=OLD/('mirror' if meta['order'] else 'traces')/(meta['base']+'-'+arm+'.json.gz')
    assert sha(name.read_bytes())==binding[name.relative_to(REPO).as_posix()]
    with gzip.open(name) as stream:t=json.load(stream)
    assert t['key']==meta['base'] and t['arm']==arm
    return t['state']['records']


def signature(r):
    def law(d):return [d[k] for k in ('chosenModel','behaviorProbabilities','predictions')]
    q=r['information']['decision']
    return [law(r['priorDecision']),q['chosenModel'],law(r['decision']),r['verdict']['goalAchieved']]


def compare(frozen):
    # Paired outcomes are read only AFTER the logger-only estimates are sealed.
    binding=json.loads((OLD/'binding.json').read_bytes())
    result={}
    for a in ARMS:
        study=frozen['readings'][a]
        count=len(study['logs'])
        total=0
        variance=0.
        exact=0
        full=0
        calibrated=[]
        for r in study['logs']:
            target=replay(r,'learned',binding)
            passive=replay(r,'passive',binding)
            stops=[i for i,x in enumerate(target) if x['information']['attempts']]
            assert len(stops)<=1
            t=stops[0] if stops else None
            law=distribution(t,a)
            assert r['matched']==(r['window']==t)
            if not r['censored']:assert r['target']==t
            assert r['probability']==float(law[r['window']])
            assert r['weight']==(float(1/law[t]) if r['matched'] else 0.)
            def y(records):return sum(x['verdict']['goalAchieved'] for x in records[8:])
            reward=(105*y(target)-352-4*len(stops))/10
            total+=reward
            variance+=reward**2*float(1/law[t]-1)/count**2
            with gzip.open(HERE/'traces'/r['trace']) as f:rows=json.load(f)['state']['records']
            if r['matched']:
                assert all(signature(s)==signature(v) for s,v in zip(rows,target,strict=True))
                assert reward==r['logicalNet']
                full+=1
            # All observed probes, including off-target ones, must preserve
            # passive prefix hits and cover the true paired outcome.
            delta=[int(s['verdict']['goalAchieved'])-int(v['verdict']['goalAchieved'])
                   for s,v in zip(rows[8:],passive[8:],strict=True)]
            assert all(sum(delta[:j+1])>=0 for j in range(16))
            possible=r['bounds']['possibleHits']
            assert sum(delta) in possible
            exact+=int(len(possible)==1)
            gain=(105*sum(delta)-4*int(r['window'] is not None))/10
            immediate=delta[r['window']-8] if r['window'] is not None else 0
            calibrated.append(dict(trace=r['trace'],gain=gain,immediate=immediate,later=sum(delta)-immediate,
                targetDelta=(105*(y(target)-y(passive))-4*len(stops))/10,inclusion=float(law[t])))
        truth=total/count
        meanDelta=sum(x['targetDelta'] for x in calibrated)/count
        support=study['support']
        assert full==support['matched']
        estimate=support['estimate']
        if estimate:
            for name,value in [('absolute',truth),('coupled',meanDelta)]:
                left,right=support['completion'][name]
                assert left-1e-10<=value<=right+1e-10
        result[a]=dict(checked=count,signatureMatches=full,identifiedFactualContrasts=exact,
            absoluteTruth=truth,pairedTruth=meanDelta,varianceHT=variance,
            absoluteError=None if not estimate else abs(estimate['logicalNetHT']-truth),
            immediate=sum(x['immediate'] for x in calibrated),later=sum(x['later'] for x in calibrated),
            calibrated=calibrated)
    ratio=result['targeted']['varianceHT']/result['uniform']['varianceHT']
    target=frozen['readings']['targeted']['support']
    passed=ratio<=.1 and target['ess']>=60 and not target['reasons']
    return dict(arms=result,varianceRatio=ratio,passesDesign=passed,promotion=False,
        newTaskAdvantage=None,scope='B120 frozen inputs and action draws only')


def persist(name,data):
    file=HERE/name
    if sys.argv[1:]==['--record']:
        with file.open('x',encoding='utf8',newline='\n') as out:
            json.dump(data,out,indent=2,allow_nan=False)
    else:assert json.loads(file.read_bytes())==data
    return json.loads(file.read_bytes())


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    assert sys.argv[1:] in ([],['--record'])
    logs=persist('scores.json',logged())
    for a in ARMS:print(a,logs['readings'][a]['support'],flush=True)
    audit=persist('comparison.json',compare(logs))
    print(audit['passesDesign'],audit['varianceRatio'],flush=True)
    if not sys.argv[1:]:
        binding=json.loads((HERE/'binding.json').read_bytes())
        for p in HERE.rglob('*'):
            if p.is_file() and p.name!='binding.json' and '__pycache__' not in p.parts:
                assert p.relative_to(REPO).as_posix() in binding
        for name,digest in binding.items():assert sha((REPO/name).read_bytes())==digest,name
