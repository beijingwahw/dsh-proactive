"""Recompute stopping, action laws, physical outcomes and attribution from frozen receipts."""
from base64 import b64decode, b64encode
from collections import Counter
import gzip
import importlib.util
import json
from math import isfinite
from pathlib import Path
import sys

from source import HERE, PROTOCOL, protocol, observations, series
REPO = HERE.parents[3]
# Reuse the prior independent file, sampling, audit-chain and calibration contracts.
base = importlib.util.spec_from_file_location('b106', HERE.parent/'phase3-batch106/verify.py')
prior = importlib.util.module_from_spec(base)
base.loader.exec_module(prior)
check, sha, SCOPES = prior.check, prior.sha, prior.SCOPES
advance, update, predict = prior.advance, prior.update, prior.predict
digests, check_learning, check_ledger = prior.digests, prior.check_learning, prior.check_ledger
acquisition, action, aggregate = prior.acquisition, prior.action, prior.aggregate
INPUTS = 'cbf47c4243d5dec18005503916533e719563d2198e895d7dc73d96970aaa0240'
import joint
import temporal
original_path=sys.path.copy()
sys.path.append(str(HERE.parent/'phase3-batch114'))
from design import solve
from oracle import step, law, GRID, initial, project, condition, experts, forecast, KEEP
sys.path[:] = original_path
from math import log


def version(arm):
    return 'tracking-task-evidence.v1'


def serialize(v,states):
    return {k:dict(mass=list(mass),successes=wins,failures=misses,weight=weight)
            for k,(mass,wins,misses,weight) in states.items()}


def revision(i, values):
    return {s:b64encode(json.dumps(dict(schema='config.v1', revision=i, value=values[j] if i else 1,
        unit='ms'), separators=(',',':')).encode()).decode() for j,s in enumerate(SCOPES)}


REVIEWS={'responsive':'audited-read.v1'}
POLICY=dict(**temporal.RULES,responsive='responsive-audit.v1',joint='joint-horizon.v1')


def verify_temporal(q,hist,index,arm,probs):
    selected,plan,gain,now=temporal.plan(hist,index,arm,24-index,probs)
    capture=q['context']['temporalPlan']
    for k in ('currentActionLocked','terminal','returnBoundClaimed'):
        assert capture[k] is plan[k]
    check(capture,plan)
    check(q['context']['predictedGain'],gain)
    check(q['predictions'],dict.fromkeys(gain,now))
    assert q['context']['quotedCost']==.4 and q['chosenModel']==selected
    assert q['candidates']==list(gain)
    assert q['behaviorProbabilities']=={k:int(k==selected) for k in gain}
    return selected,max(gain.values())


def review(prefix, rule, values, cond, raw):
    """Rescore both hypotheses from the start of training, using only
    the original actions and the independently checked paid scope."""
    source=next((i for i,r in enumerate(prefix) if r['information']['attempts']),None)
    if source is None or rule not in REVIEWS.values():
        return None
    origin=prefix[source]
    target=origin['information']['observation']['scope']
    if target==origin['decision']['chosenModel']:
        return None
    full=shadow=project(initial)
    a=b=1.
    first=None
    ids=[]
    for j,r in enumerate(prefix):
        chosen=r['decision']['chosenModel']==target
        value=int(0<=values[j][SCOPES.index(target)]<=1000)
        if chosen and 0<j-source<=4:
            ids.append(r['decision']['id'])
            f,g=forecast(full),forecast(shadow)
            a*=f if value else 1-f
            b*=g if value else 1-g
            if first is None and a<b:
                first=j-source
        full=step(full,value if chosen or j==source else None)
        shadow=step(shadow,value if chosen else None)
    check(cond[target],forecast(full))
    age=len(prefix)-source
    def preferred(p):
        x,y=(raw[s]*(p if s==target else cond[s]) for s in SCOPES)
        return SCOPES[int(law(x,y)[1]>.5)]
    f,g=forecast(full),forecast(shadow)
    left,right=preferred(f),preferred(g)
    reason='use'
    if first is not None:
        reason='contradicted'
    elif age>4:
        reason='expired'
    elif a<=b and left!=target and right==target:
        reason='preserve-exposure'
    if reason!='use':
        cond[target]=g
    return dict(version=rule,source=origin['information']['decision']['id'],age=age,scope=target,
                shadow=serialize('tracking-task-evidence.v1',{target:shadow})[target],followUps=ids,
                fullLikelihood=a,shadowLikelihood=b,defeatAt=first,fullP=f,shadowP=g,
                fullPreferred=left,shadowPreferred=right,reason=reason)


def buy(p,q,masses,n,arm):
    keys=['none','inspect:s0','inspect:s1']
    h=min(5,24-n)
    v=solve(tuple(masses[s] for s in SCOPES),((1,)*n,)*2,h)
    gain=[0.,v['raw'][1]-v['wait'],v['raw'][2]-v['wait']]
    best=2 if gain[2]>gain[1]+1e-12 else 1
    choice=keys[best] if gain[best]>1e-12 else 'none'
    def names(values):
        return dict(zip(keys,values))
    now=v['immediate']
    plan=dict(version=POLICY[arm],remainingTasks=24-n,horizon=h,noReadGoals=v['goals'][0],
              expectedGoals=names(v['goals']),buyGain=names(v['raw']),
              waitOption=v['wait'],waitSpendProbability=v['spend'],threshold=v['wait'],
              currentActionLocked=False,consumer='audited-read.v1',returnBoundClaimed=False,
              windowChanges={s:[True]*n for s in SCOPES},
              quotePolicy=POLICY[arm],referenceImmediate=names(now),
              omissionGoals=names(v['masked']),creditComponents={})
    for j in (1,2):
        current=10.5*(now[j]-now[0])
        change=10.5*(v['masked'][j]-v['goals'][0])-current
        label=10.5*(v['goals'][j]-v['masked'][j])
        check(current+change+label-.4,v['raw'][j])
        plan['creditComponents'][keys[j]]=dict(current=current,actionFeedback=change,label=label)
    check(q['context']['stopping'],plan)
    check(q['context']['predictedGain'],names(gain))
    assert q['context']['priorPredictions']==p['predictions'] and q['context']['quotedCost']==.4
    check(q['predictions'],names(now))
    assert q['candidates']==keys and q['chosenModel']==choice
    assert q['behaviorProbabilities']=={k:int(k==choice) for k in keys}
    return choice,max(gain)


def quote(p,q,belief,n,arm):
    keys=['none','inspect:s0','inspect:s1']
    assert arm=='joint'
    h=24-n
    _,_,_,chosen,wait,spend,gain,now,goals=joint.value(belief,h)
    def names(values):
        return dict(zip(keys,values))
    plan=dict(version=POLICY[arm],horizon=h,remainingTasks=24-n,
              quotePolicy=POLICY[arm],
              currentActionLocked=False,returnBoundClaimed=False,
              consumer='verified-pair.v1',
              referenceImmediate=names(now),expectedGoals=names(goals),buyGain=names(gain),
              waitOption=wait,waitSpendProbability=spend)
    check(q['context']['jointPlan'],plan)
    assert 0<=q['context']['jointPlan']['waitSpendProbability']<=1
    assert q['context']['priorPredictions']==p['predictions'] and q['context']['quotedCost']==.4
    check(q['predictions'],names(now))
    adjusted=[0.,gain[1]-wait,gain[2]-wait]
    check(q['context']['predictedGain'],names(adjusted))
    assert q['candidates']==keys and q['chosenModel']==keys[chosen]
    assert q['behaviorProbabilities']=={k:int(i==chosen) for i,k in enumerate(keys)}
    return keys[chosen],max(adjusted)


def score(spec, case, arm, trace):
    assert trace['protocol'] == PROTOCOL and trace['inputs'] == INPUTS
    assert trace['key'] == case['key'] and trace['arm'] == arm
    assert trace['node'].startswith(('v24.','v22.'))
    state = trace['state']
    mode = arm if arm in ('static','frozen','reset','shuffled') else 'full'
    rule=POLICY.get(arm)
    timed=arm in temporal.RULES
    locked=timed
    hist=[[],[]]
    info='value' if rule and arm!='passive' else 'none'
    belief=joint.START
    sources=[]
    memory = dict(version=version(arm), halfLifeTasks=8)
    config = dict(tenantId='task-series', scopes=SCOPES, seed=5931, mode=mode, objective='valid-config',
        forecast='task-window', information=info, trainingInformation='none', informationBudget=1,
        conditionalMemory=memory, actionSampling='epsilon-uniform-48.v1',
        actionEntropy=dict(method='host-uniform-48.v1', sourceId='common-draws'))
    if arm=='masked':
        config['informationLearning']='action-only-feedback.v1'
    if rule:
        config['acquisitionRule'] = rule
    if mode == 'shuffled':
        config['feedbackAblation'] = 'observed-scope-permutation.v1'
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
        frozen = not train and mode in ('frozen','static')
        reset = not train and mode == 'reset'
        policy = 'none' if train else info
        if i == 0 or reset:
            history, events, tick = [], [], 0
            masses = {s:initial for s in SCOPES}
        if not frozen:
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
        if mode=='shuffled':
            suffix+='/observed-scope-permutation.v1'
        suffix+='/'+version(arm)+'/half-life.8'
        if arm=='masked':
            suffix+='/action-only-feedback.v1'
        suffix+='/epsilon-uniform-48.v1/action-entropy.common-draws'
        acquisition_version='/'+rule if rule else ''
        acting_mode='full' if train else mode
        action_version=acquisition_version+('/no-read.v1' if arm=='passive' else '')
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
        if locked and not train:
            assert a['context']['actionLawSource']==p['id']
            assert a['behaviorProbabilities']==p['behaviorProbabilities']
        else:
            assert 'actionLawSource' not in a['context']
        if rule and not train:
            assert ctx['acquisitionRule']==config['acquisitionRule']
            assert ctx['nextTaskAt'] == (start+3000 if i<23 else None)
            assert ctx['remainingTasks'] == 24-i
        assert ctx['baselineDigests'] == digests(base) and ctx['conditionalMemory'] == memory
        assert q['context']['parentDecisionId'] == a['context']['priorDecisionId'] == p['id']
        assert q['context']['priorPredictions']==p['predictions'] and q['context']['quotedCost']==.4
        assert a['context']['informationDecisionId'] == q['id']
        check(ctx['conditionalEvidence'], dict(**memory, arms=serialize(version(arm),masses), tick=tick, taskAt=clock, observed=observed))
        n = 0 if reset else 8 if frozen else i
        raw = {s:(1+n)/(2+n) for s in SCOPES}
        assert ctx['windowForecast']['samples'] == {s:n for s in SCOPES}
        assert ctx['rawPredictions'] == raw
        cond = {s: forecast(project(m) if frozen else m) for s,m in masses.items()}
        evidence=review(state['records'][:i],REVIEWS.get(arm),case['values'],cond,raw)
        for receipt in (p,a):
            if evidence is None:
                assert 'readReview' not in receipt['context']
            else:
                check(receipt['context']['readReview'],evidence)
        check(ctx['conditionalPredictions'], cond)
        direct=bool(rule and arm!='responsive' and not train)
        assert ('temporalPlan' in q['context'])==bool(timed and not train and reads and policy=='value')
        for d in (p,a):
            assert ('temporalGoal' in d['context'])==(timed and not train)
            assert ('jointGoal' in d['context'])==(arm=='joint' and not train)
        if timed and not train:
            assert q['context']['assumption']==('fixed current action, per-file successor model, stable timely labels, one successor only'
                if reads and policy=='value' else 'temporal forecasts, no read available under this policy or allowance')
            model,prob=temporal.describe(hist,i,arm,sources)
            best=model['preferred']
            for d in (p,a):
                assert d['context']['predictionComposition']=='temporal-goal-direct.v1'
                actual=d['context']['temporalGoal']
                # e and peak can grow exponentially. Check relative errors
                # without changing the independent state or cached forecast.
                for given,expected in zip(actual['arms'],model['arms'],strict=True):
                    for k in ('e','peak','stayLikelihood','flipLikelihood'):
                        assert type(given[k]) in (int,float) and isfinite(given[k])
                        assert abs(given[k]/expected[k]-1)<1e-12
                    for k in ('n','wins','active','lastTick','lastLabel','first'):
                        assert type(given[k]) is type(expected[k])
                check({**actual,'arms':[{**g,'e':v['e'],'peak':v['peak']}
                       for g,v in zip(actual['arms'],model['arms'],strict=True)]},model)
            check(p['predictions'],dict(zip(SCOPES,prob)))
        elif direct:
            assert q['context']['assumption']==('stationary paired goals, timely verification and stable revisions, shared decision quote, one read'
                if reads and policy=='value' else 'stationary paired goals, no read available under this policy or allowance')
            common,cells,prob=joint.table(belief,arm=='independent')
            best=SCOPES[joint.best(belief)]
            model=dict(version='paired-goal-mixture.v1',independent=arm=='independent',
                counts=list(belief[:4]),pair={-1:'different',0:'miss',1:'hit',2:'none'}[belief[4]],
                sources=sources,commonProbability=common,cells=list(cells),preferred=best)
            for d in (p,a):
                assert d['context']['predictionComposition']=='joint-goal-direct.v1'
                check(d['context']['jointGoal'],model)
            check(p['predictions'],dict(zip(SCOPES,prob)))
        else:
            assert all('jointGoal' not in d['context'] for d in (p,a))
            check(p['predictions'], {s:raw[s]*cond[s] for s in SCOPES})
        # Original binary64 values decide ties. Check forecasts above with
        # independent matrix algebra before using this captured rounding.
        nets = {s:10*x-.2-.1-1-.4-.5*(1-x) for s,x in p['predictions'].items()}
        check(ctx['expectedNetValue'], nets)
        if not direct:
            best = max(SCOPES, key=nets.get)
        action(p, case['draws'][i][0], best, 'prior')
        assert ('stopping' in q['context'])==bool(arm=='responsive' and not train and reads)
        assert ('jointPlan' in q['context'])==bool(arm=='joint' and not train and reads and policy=='value')
        assert 'futureLabel' not in q['context'] and 'referencePlan' not in q['context']
        if rule and not train and reads and policy=='value':
            if timed:
                check(q['context']['priorPredictions'],dict(zip(SCOPES,prob)))
                selected,gain=verify_temporal(q,hist,i,arm,prob)
            elif direct:
                selected,gain=quote(p,q,belief,n,arm)
            else:
                selected,gain=buy(p,q,masses,n,arm)
        else:
            selected,gain=acquisition(p,policy,0 if direct else reads,False,history,q,24-i)
        if not frozen and reads:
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
            if direct and not timed:
                other=SCOPES[1-SCOPES.index(scope)]
                z=int(truth[scope])
                compatible=[(divmod(k,2),w) for k,w in enumerate(cells)
                            if divmod(k,2)[SCOPES.index(scope)]==z]
                final[other]=sum(w*pair[SCOPES.index(other)] for pair,w in compatible)/sum(w for _,w in compatible)
            if arm!='masked':
                labels[scope] = 'verified-observation'
            if not locked:
                best = max(SCOPES, key=final.get)
        else:
            assert observation is None and a['context']['observedRevision'] is None
        check(a['predictions'],final)
        check(a['context']['expectedNetValue'],{s:10.5*x-2.2-.4*paid for s,x in final.items()})
        chosen = action(a, case['draws'][i][1], best, 'action')
        assert 'referenceAction' not in a['context']
        if paid:
            ref=SCOPES[int(case['draws'][i][1]>=int(p['behaviorProbabilities']['s0']*GRID))]
            assert a['context']['response']==dict(version='same-draw-response.v1',priorId=p['id'],
                reference=ref,redirected=ref!=chosen,inspected=selected[8:])
            assert int(truth[chosen])>=int(truth[ref])
        else:
            assert 'response' not in a['context']
        if paid and scope!=chosen and arm!='masked':
            belief=joint.both(belief,*[int(truth[k]) for k in SCOPES])
            sources.append(q['id'])
            hist[SCOPES.index(scope)].append((i,int(truth[scope])))
        else:
            belief=joint.add(belief,SCOPES.index(chosen),int(truth[chosen]))
        sources.append(a['id'])
        hist[SCOPES.index(chosen)].append((i,int(truth[chosen])))
        ok=truth[chosen]
        op = r['operationId']
        manifest = verify(op, task, a['id'], end, 'goal-verified' if ok else 'tool-completed')
        assert manifest == r['observation']['artifact']
        assert json.loads(manifest) == dict(version='valid-config-change.v1', taskId=task, decisionId=a['id'],
            operationId=op, scope=chosen, digest=digests(files)[chosen])
        v = r['verdict']
        assert v['goalAchieved'] is ok and v['accepted'] == truth and v['conditionalEligible']
        assert v['status'] == ('goal-achieved' if ok else 'goal-not-achieved')
        if not train:
            choices.append(int(chosen[-1]))
            if not ok:
                misses.append(i-8)
        labels[chosen] = 'verified-goal'
        if not frozen:
            for scope, kind in labels.items():
                shuffled = phase=='eval' and mode=='shuffled'
                target = SCOPES[1-SCOPES.index(scope)] if shuffled else scope
                y = truth[scope]
                masses[target] = condition(masses[target],int(y))
                observed[target] = y
                did = p['id']+'/conditional-goal/'+target
                events.append(dict(taskId='decision:'+did, decisionId=did, success=y,
                    forecastP=ctx['conditionalPredictions'][target], at=end,
                    taskContext='file-goal-given-change', source='direct',
                    evidenceKind='synthetic-feedback' if shuffled else kind,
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

def load_cases():
    spec = protocol()
    arms = [spec['candidate'],*spec['controls']]
    inputs = (HERE/'inputs.json').read_bytes()
    assert sha(inputs) == INPUTS
    natural = observations(spec['source'])
    assert len(natural)==80 and natural[-1]['day']<'2024-11-05'
    assert (HERE/'upptime/index.json').read_bytes()==(HERE.parent/'phase3-batch115/upptime/index.json').read_bytes()
    assert len(arms)==12 and len(spec['cases'])==83
    for batch in (107,108,109,110,111,112,113,114,115):
        old = HERE.parent/f'phase3-batch{batch}/upptime/snapshots.json'
        assert set(json.loads((HERE/'upptime/snapshots.json').read_bytes())).isdisjoint(json.loads(old.read_bytes()))
    cases = [{**c,'values':series(c,natural)} for c in spec['cases']]
    for index,c in enumerate(cases[:27]):
        assert c['block']==index//9 and c['pair']==[[0,1],[0,2],[1,2]][index//3%3]
        assert c['scale']==[1,4,'calibrated'][index%3] and c['draws']==cases[index-index%3]['draws']
        for k,values in enumerate(c['values']):
            for j,value in zip(c['pair'],values,strict=True):
                raw=natural[8+c['block']*24+k]['values'][j]
                center=sorted(r['values'][j] for r in natural[:8])
                assert value==(2000*raw//(center[3]+center[4]) if index%3==2 else raw*c['scale'])
    assert json.loads(inputs) == dict(protocol=PROTOCOL, arms=arms, train=8, evaluate=16, budget=spec['budget'],
        cases=[{k:c[k] for k in ('key','draws','values')} for c in cases])
    return spec, cases, arms


def pair(runs,rows):
    records=[runs[k]['state']['records'] for k in ('safe','masked','passive')]
    paid=None
    changes=[]
    diff=[]
    full,masked,blind=records
    for i,(a,b,c) in enumerate(zip(*records,strict=True)):
        phase=i-8
        def motion(r):
            d=r['decision']
            return d['chosenModel'],d['behaviorProbabilities'],r['verdict']['goalAchieved']
        assert motion(b)==motion(c)
        if paid is None:
            assert motion(a)==motion(c)
            for key in ('predictions','chosenModel','behaviorProbabilities'):
                assert a['priorDecision'][key]==b['priorDecision'][key]==c['priorDecision'][key]
            assert a['information']['decision']['chosenModel']==b['information']['decision']['chosenModel']
            if a['information']['attempts']:
                paid=phase
                assert 0<=paid<15
                for r in (a,b):
                    assert r['decision']['context']['response']['redirected'] is False
                assert a['information']['observation']['bytes']==b['information']['observation']['bytes']
        if i>=8:
            if motion(a)[0]!=motion(b)[0]:changes.append(phase)
            diff.append(int(motion(a)[2])-int(motion(b)[2]))
    for k in ('safe','masked'):
        assert rows[k]['queries']==([] if paid is None else [paid])
    extra=paid is not None and full[paid+8]['decision']['chosenModel']!=full[paid+8]['information']['observation']['scope']
    if not extra: assert not changes
    assert all(k>paid for k in changes)
    delta=sum(diff)
    check(rows['safe']['eval']['logicalNet']-rows['passive']['eval']['logicalNet'],
          10.5*delta-.4*int(paid is not None))
    first=[None,None]
    active=0
    for i,r in enumerate(full[8:]):
        for j,a in enumerate(r['priorDecision']['context']['temporalGoal']['arms']):
            if a['active']:
                if first[j] is None:first[j]=a['first']
                active+=1
    return dict(readAt=paid,extra=extra,actionsChanged=changes,lift=diff,delta=delta,active=active,first=first,
                nextHit=0 if paid is None else diff[paid+1],later=0 if paid is None else sum(diff[paid+2:]))


def grade_case(args):
    folder,spec,case,arms,record=args
    # Recording may overlap collection. Read only complete gzip streams.
    if record:
        import time
        for _ in range(300):
            if all((folder/(case['key']+'-'+a+'.json.gz')).is_file() for a in arms):
                break
            time.sleep(1)
    rows, runs = {}, {}
    for a in arms:
        try:
            with gzip.open(folder/(case['key']+'-'+a+'.json.gz')) as f:
                runs[a] = json.load(f)
            rows[a] = score(spec,case,a,runs[a])
        except Exception:
            print('error scoring',case['key'],a,file=sys.stderr)
            raise
    assert all(row['train']['reads']==0 for row in rows.values())
    for a in arms:
        for b in arms:
            if version(a)==version(b):
                assert rows[a]['train']['hits']==rows[b]['train']['hits']
    pairs=pair(runs,rows)
    return dict(key=case['key'],cohort=case['cohort'],block=case.get('block'),arms=rows,pairs=pairs)


def grade(folder):
    from concurrent.futures import ProcessPoolExecutor
    spec, cases, arms = load_cases()
    record=sys.argv[1:]==['--record']
    paths = []
    with ProcessPoolExecutor(max_workers=3) as pool:
        for row in pool.map(grade_case,[(folder,spec,c,arms,record) for c in cases]):
            paths.append(row)
            if record:
                print(len(paths),row['cohort'],row['pairs'],flush=True)
    assert len(list(folder.glob('*'))) == len(paths)*len(arms)
    groups = {}
    for group in sorted({r['cohort'] for r in paths}):
        subset = [p for p in paths if p['cohort']==group]
        group_rows = {}
        for arm in arms:
            group_rows[arm] = aggregate([p['arms'][arm] for p in subset],'eval')
        pairs=[p['pairs'] for p in subset]
        contrasts=dict(reads=sum(r['readAt'] is not None for r in pairs),
            activations=sum(sum(k is not None for k in x['first']) for x in pairs),
            **{k:sum(x[k] for x in pairs) for k in ('extra','delta','active','nextHit','later')},
            net={arm:round(group_rows['safe']['net']-group_rows[arm]['net'],6) for arm in arms},
            logicalNet={arm:round(group_rows['safe']['logicalNet']-group_rows[arm]['logicalNet'],6) for arm in arms})
        leave=[]
        if group.startswith('timeout-'):
            for b in range(3):
                other=[p for p in subset if p['block']!=b]
                assert len(other)==6
                leave.append({a:sum(p['arms']['safe']['eval']['net']-p['arms'][a]['eval']['net']
                                  for p in other) for a in ['passive','static','joint','masked']})
        groups[group]=dict(arms=group_rows,contrasts=contrasts,omitBlock=leave)
        print(group,contrasts)
    return dict(protocol=PROTOCOL, inputs=INPUTS, promotion=False, cohorts=groups, paths=paths,
                offlineEvaluation='unidentified for alternative inspection policies; deterministic behavior lacks support')


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('assertions required')
    result = grade(HERE/'traces')
    path = HERE/'scores.json'
    if sys.argv[1:] == ['--record']:
        with path.open('x',encoding='utf8') as f:
            json.dump(result,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:] and json.loads(path.read_bytes()) == result
        binding = json.loads((HERE/'binding.json').read_bytes())
        assert all(f.relative_to(REPO).as_posix() in binding for f in HERE.rglob('*')
                   if f.is_file() and f.name != 'binding.json' and '__pycache__' not in f.parts)
        for rel,digest in binding.items():
            assert sha((REPO/rel).read_bytes()) == digest, rel
