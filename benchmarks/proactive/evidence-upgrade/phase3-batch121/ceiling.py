"""Post-hoc full-information ceiling. No labels or results exported to the policy."""
from collections import Counter
import gzip
import json
import sys
from verify import HERE, OLD, ARMS, SCOPES, load_cases, distribution, replay
from game import counts, region, pref, initial, project, update, advance, audit


def simulate(case,t):
    memory=(project(initial),)*2
    extra=rescued=None
    chosen=[]
    control=[]
    hits=[]
    safe=[]
    for i,values in enumerate(case['values']):
        forced=region(case['draws'][i][1])
        best=pref(memory,counts(i))
        if rescued is not None and i>=20:
            rich=list(memory)
            rich[rescued]=extra
            prefer=pref(tuple(rich),counts(i))
            legal=audit(None,case,t,i,control)['safe']
            best=prefer if SCOPES[prefer] in legal else SCOPES.index(legal[0])
            safe.append(dict(i=i,legal=legal,prefer=prefer,best=best))
        ref=best if forced is None else forced
        labels=[int(0<=v<=1000) for v in values]
        action=ref
        if i==t and forced is None and not labels[best]:
            action=1-best
        if i==t and action!=ref and labels[action]:
            rescued=action
            extra=advance(memory[action],1)
        elif rescued is not None:
            extra=advance(extra,labels[rescued] if action==rescued else -1)
        # The reference filter at acquisition consumes only the original
        # action's verified result. Subsequent updates follow the executed arm.
        memory=update(memory,ref,labels[ref])
        control.append(SCOPES[ref])
        chosen.append(action)
        hits.append(labels[action])
    return dict(chosen=chosen,hits=hits,safe=safe)


def check_actions(sim,rows):
    assert sim['chosen']==[SCOPES.index(r['decision']['chosenModel']) for r in rows]
    assert sim['hits']==[int(r['verdict']['goalAchieved']) for r in rows]


def run():
    spec,cases=load_cases()
    logs=json.loads((HERE/'scores.json').read_bytes())['readings']
    binding=json.loads((OLD/'binding.json').read_bytes())
    allrows=[]
    for n in range(0,120,4):
        case,m=cases[n],spec['cases'][n]
        arms=[None,*range(8,24)]
        scenarios={t:simulate(case,t) for t in arms}
        base=scenarios[None]
        check_actions(base,replay(m,'passive',binding))
        goal=replay(m,'learned',binding)
        t0=next((i for i,x in enumerate(goal) if x['information']['attempts']),None)
        check_actions(scenarios[t0],goal)
        for arm in ARMS:
            for j in range(n,n+4):
                log=logs[arm]['logs'][j]
                with gzip.open(HERE/'traces'/log['trace']) as f:trace=json.load(f)
                assert trace['key']==cases[j]['key']
                check_actions(scenarios[log['window']],trace['state']['records'])
        outcomes=[]
        for t,s in scenarios.items():
            delta=[a-b for a,b in zip(s['hits'],base['hits'],strict=True)]
            assert all(sum(delta[:j+1])>=0 for j in range(24))
            immediate=delta[t] if t is not None else 0
            later=sum(delta)-immediate
            changes=[i for i in range(24) if i!=t and s['chosen'][i]!=base['chosen'][i]]
            assert not changes or immediate==1 and min(changes)>=max(t+1,20)
            outcomes.append(dict(window=t,immediate=immediate,later=later,changes=changes,
                gain=(105*sum(delta)-4*(t is not None))/10))
        expected={}
        for arm in ARMS:
            probs=distribution(t0,arm)
            expected[arm]={k:sum(float(probs[o['window']])*o[k] for o in outcomes)
                           for k in ['immediate','later','gain']}
        allrows.append(dict(base=m['base'],order=m['order'],block=m['block'],target=t0,
                            expected=expected,outcomes=outcomes))
    def cell(g):return next(x for x in g['outcomes'] if x['window']==g['target'])
    opportunities=[x for g in allrows for x in g['outcomes'] if x['window'] is not None]
    rollup=dict(paths=len(allrows),paidStops=len(opportunities),
        rescues=sum(x['immediate'] for x in opportunities),
        laterChanges=sum(bool(x['changes']) for x in opportunities),
        laterDist=dict(sorted(Counter(str(x['later']) for x in opportunities).items())),
        pathsWithPossibleLaterLift=sum(any(x['later']>0 for x in g['outcomes']) for g in allrows),
        hindsightLater=sum(max(x['later'] for x in g['outcomes']) for g in allrows),
        hindsightLogicalLift=sum(max(x['gain'] for x in g['outcomes']) for g in allrows),
        target={k:sum(cell(g)[k] for g in allrows) for k in ('immediate','later','gain')},
        expected={a:{k:sum(g['expected'][a][k] for g in allrows)
                     for k in ['immediate','later','gain']} for a in ARMS})
    return dict(usesHiddenOutcomes=True,trainable=False,deployable=False,
        counts=dict(executedLogChecks=240,pairedBaseChecks=30,pairedTargetChecks=30),
        rollup=rollup,details=allrows)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    report=run()
    file=HERE/'ceiling.json'
    if sys.argv[1:]==['--record']:
        with file.open('x',encoding='utf8',newline='\n') as f:json.dump(report,f,indent=2)
    else:assert not sys.argv[1:] and json.loads(file.read_bytes())==report
    print(report['rollup'])
