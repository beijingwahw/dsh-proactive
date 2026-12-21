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
INPUTS = 'd92904b3df7e72355970641a8fe1e6f757479495dcbd076b9c9fe47b298e0d62'
import joint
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
POLICY=dict(responsive='responsive-audit.v1',locked='joint-lock.v1',joint='joint-horizon.v1',
            masked='joint-horizon.v1',passive='joint-horizon.v1',independent='joint-independent.v1',
            short='joint-short.v1')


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
    h=min(5,24-n) if arm=='short' else 24-n
    _,_,_,chosen,wait,spend,gain,now,goals=joint.value(belief,h,arm=='independent')
    def names(values):
        return dict(zip(keys,values))
    plan=dict(version=POLICY[arm],horizon=h,remainingTasks=24-n,
              quotePolicy=POLICY['joint'] if arm=='locked' else POLICY[arm],
              currentActionLocked=arm=='locked',returnBoundClaimed=False,
              consumer='action-only-feedback.v1' if arm=='masked' else 'verified-pair.v1',
              referenceImmediate=names(now),expectedGoals=names(goals),buyGain=names(gain),
              waitOption=wait,waitSpendProbability=spend)
    check(q['context']['jointPlan'],plan)
    assert 0<=q['context']['jointPlan']['waitSpendProbability']<=1
    assert q['context']['priorPredictions']==p['predictions'] and q['context']['quotedCost']==.4
    check(q['predictions'],names([now[0]]*3 if arm=='locked' else now))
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
    locked=arm=='locked'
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
        if direct:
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
        assert ('jointPlan' in q['context'])==bool(direct and reads and policy=='value')
        assert 'futureLabel' not in q['context'] and 'referencePlan' not in q['context']
        if rule and not train and reads and policy=='value':
            if direct:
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
            if direct:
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
        else:
            belief=joint.add(belief,SCOPES.index(chosen),int(truth[chosen]))
        sources.append(a['id'])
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
    assert len(natural)==72 and natural[-1]['day']<'2025-02-13'
    for batch in (107,108,109,110,111,112,113,114):
        old = HERE.parent/f'phase3-batch{batch}/upptime/snapshots.json'
        assert set(json.loads((HERE/'upptime/snapshots.json').read_bytes())).isdisjoint(json.loads(old.read_bytes()))
    cases = [{**c,'values':series(c,natural)} for c in spec['cases']]
    assert json.loads(inputs) == dict(protocol=PROTOCOL, arms=arms, train=8, evaluate=16, budget=spec['budget'],
        cases=[{k:c[k] for k in ('key','draws','values')} for c in cases])
    return spec, cases, arms


def pair(runs,rows):
    keys=('joint','masked','locked','passive')
    stages=[runs[k]['state']['records'] for k in keys]
    paid=None
    extra=redirect=False
    hits=[]
    for i,group in enumerate(zip(*stages)):
        actual,masked,locked,passive=group
        if paid is None:
            for key in ('predictions','chosenModel','behaviorProbabilities'):
                assert all(r['priorDecision'][key]==actual['priorDecision'][key] for r in group)
                assert all(r['decision'][key]==actual['decision'][key] for r in group[:2])
            assert locked['decision']['chosenModel']==passive['decision']['chosenModel']
            assert all(r['information']['decision']['chosenModel']==actual['information']['decision']['chosenModel']
                       for r in group[:3])
            if actual['information']['attempts']:
                assert i>=8
                paid=i-8
                obs=actual['information']['observation']
                for r in group[:3]:
                    read=r['information']['observation']
                    assert (read['scope'],read['bytes'])==(obs['scope'],obs['bytes'])
                    assert r['decision']['context']['response']['reference']==passive['decision']['chosenModel']
                extra=actual['decision']['chosenModel']!=obs['scope']
                redirect=actual['decision']['chosenModel']!=passive['decision']['chosenModel']
                assert int(actual['verdict']['goalAchieved'])>=int(passive['verdict']['goalAchieved'])
            else:
                assert all(r['decision']['chosenModel']==passive['decision']['chosenModel'] for r in group)
        if i>=8:
            hits.append(tuple(int(r['verdict']['goalAchieved']) for r in group))
    for k in keys[:3]:
        assert rows[k]['queries']==([] if paid is None else [paid])
    if not extra:
        assert rows['joint']['choices']==rows['masked']['choices']
    immediate=0 if paid is None else hits[paid][0]-hits[paid][3]
    branch=sum(h[1]-h[3] for h in hits)-immediate
    label=sum(h[0]-h[1] for h in hits)
    delta=sum(h[0]-h[3] for h in hits)
    assert delta==immediate+branch+label and 0<=immediate<=int(redirect)
    check(rows['joint']['eval']['logicalNet']-rows['passive']['eval']['logicalNet'],
          10.5*delta-.4*int(paid is not None))
    return dict(readAt=paid,extra=extra,redirect=redirect,immediate=immediate,
                actionFeedback=branch,label=label,delta=delta,
                late=0 if paid is None else sum(h[0]-h[3] for h in hits[paid+5:]),
                changed=sum(x!=y for x,y in zip(rows['joint']['choices'],rows['masked']['choices'])),
                versusLocked=sum(h[0]-h[2] for h in hits))


def prequential(runs):
    '''Score specialists on the exact same observed control labels.
    Use a forward likelihood and a separate shortest expert path per scope.
    Unseen task ticks propagate state without charging any log loss.
    '''
    passive=runs['passive']['state']['records']
    summary=dict(pooled=0.,switching=0.,tracking=0.,labels=0)
    details={}
    for s in SCOPES:
        joint=[.5,.5]
        best=[log(2)]*2
        prior_loss=[0.,0.]
        mixed=0.
        count=0
        for i,r in enumerate(passive):
            if i:
                def jump(a,b):
                    return (1+KEEP)/2 if a==b else (1-KEEP)/2
                joint=[sum(joint[a]*jump(a,b) for a in range(2)) for b in range(2)]
                best=[min(best[a]-log(jump(a,b)) for a in range(2)) for b in range(2)]
            ctx=r['priorDecision']['context']
            state=ctx['conditionalEvidence']['arms'][s]
            check(state['weight'],joint[0]/sum(joint))
            d=r['decision']
            if d['chosenModel']!=s:
                continue
            assert r['verdict']['conditionalEligible']
            hit=r['verdict']['goalAchieved']
            stable=(1+state['successes'])/(2+state['successes']+state['failures'])
            switching=sum(state['mass'][1::2])
            observed=ctx['conditionalPredictions'][s]
            lik=[z if hit else 1-z for z in (stable,switching,observed)]
            for j in range(2):
                joint[j]*=lik[j]
                best[j]-=log(lik[j])
                prior_loss[j]-=log(lik[j])
            mixed-=log(lik[2])
            count+=1
            if i>=8:
                for key,z in zip(('pooled','switching','tracking'),lik):
                    summary[key]-=log(z)
                summary['labels']+=1
        check(-log(sum(joint)),mixed)
        fixed=min(prior_loss)+log(2)-(len(passive)-1)*log((1+KEEP)/2)
        assert mixed<=min(best)+1e-11 and min(best)<=fixed+1e-11
        details[s]=dict(labels=count,loss=mixed,bestPenalizedPath=min(best),bestFixedBound=fixed)
    assert summary['labels']==16
    return dict(**summary,fullPathCheck=details)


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
    reasons={a:dict(Counter(r['priorDecision']['context']['readReview']['reason']
                for r in runs[a]['state']['records'] if 'readReview' in r['priorDecision']['context']))
                for a in REVIEWS}
    return dict(key=case['key'],cohort=case['cohort'],arms=rows,
                      pairs=pairs,reasons=reasons,loss=prequential(runs))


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
            reasons=dict(sum((Counter(p['reasons']['responsive']) for p in subset),Counter())),
            **{k:sum(x[k] for x in pairs) for k in ('extra','redirect','immediate','actionFeedback','label','delta','late','changed','versusLocked')},
            net={arm:round(group_rows['joint']['net']-group_rows[arm]['net'],6) for arm in arms},
            logicalNet={arm:round(group_rows['joint']['logicalNet']-group_rows[arm]['logicalNet'],6) for arm in arms})
        loss={k:sum(r['loss'][k] for r in subset) for k in ('pooled','switching','tracking','labels')}
        groups[group]=dict(arms=group_rows,contrasts=contrasts,loss=loss)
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
