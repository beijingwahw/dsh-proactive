"""Independently reconstruct paid information, choice, predicted utility and every verified alert."""
import argparse
import base64
import copy
import importlib.util
import json
import math
from pathlib import Path
import re

from audit import here, protocol, data, sha, instant, ms, unpack, verify

spec=importlib.util.spec_from_file_location('prior_reference',here.parent/'phase3-batch80/score.py')
prior=importlib.util.module_from_spec(spec)
spec.loader.exec_module(prior)
encode=lambda v:json.dumps(v,ensure_ascii=False,separators=(',',':'))
split=ms(instant(protocol['split']))


def status(declaration,upstream):
    ok=prior.truth(declaration,upstream)
    if ok is not None: return 'allowed' if ok else 'excluded'
    return 'absent' if declaration is None else 'unsupported'


def policy(w,history,arm):
    rows=[] if arm=='reset' else [h for h in history if arm!='frozen' or not h['eval']]
    labels=list(rows)
    evaluation=next((i for i,h in enumerate(rows) if h['eval']),len(rows))
    if arm=='shuffled':
        for i in range(evaluation,len(rows)-3,4):
            labels[i:i+4]=rows[i:i+4][::-1]
    cases=[(s,o,int(arm!='erased' and status(o['range'],w['version'])=='excluded')) for s,o in zip(rows,labels)]
    global_rows=cases[-24:]
    pooled=(1+sum(hit for _,_,hit in global_rows))/(3+len(global_rows))
    def origins(cases):return [[s['id'],o['id']] for s,o,_ in cases]
    scores,prob,local={},{},{}
    for c in w['candidates']:
        name=c['name']
        sub=[] if arm=='pooled' else [v for v in cases if v[0]['name']==name][-6:]
        weights=[1+int(c['version'].split('.')[0]==s['version'].split('.')[0]) for s,_,_ in sub]
        prob[name]=(2*pooled+sum(weight*row[2] for weight,row in zip(weights,sub)))/(2+sum(weights))
        local[name]=origins(sub)
        visits=sum(name in h['offered'] for h in history)
        bonus=.25*(1+visits)/(len(history)+2)/(1+len(sub))
        if not w['evaluation'] or arm=='rotation':
            scores[name]=-sum(h['name']==name for h in history)
        elif arm=='static': scores[name]=0
        else: scores[name]=prob[name]+(0 if arm=='greedy' else bonus)
    best=None
    for name in sorted(scores):
        if best is None or scores[name]>scores[best]+1e-12:best=name
    return best,prob,scores,origins(global_rows),local


def metrics():
    return {k:0 for k in ('reads','bytes','alerts','allowed','absent','unsupported','unselected','emptyWindows','contested',
            'attainable','candidates','predictionSquaredError','reasoningMs','actionMs','waitingMs')}


def score(run, provider, arm):
    tenant='release-triage/'+provider
    assert (run['provider'],run['tenant'],run['arm'])==(provider,tenant,arm)
    assert run['binding']==sha((here/'binding.json').read_bytes())
    training,evaluation=metrics(),metrics()
    hist,trace,anchors=[],[],[]
    ids,opids,attempts=set(),set(),set()
    anchor=None
    for i,entry in enumerate(data['streams'][provider]):
        at=entry['at']
        testing=at>=split
        m=evaluation if testing else training
        if not entry['candidates']:
            m['emptyWindows']+=1
            continue
        index=len(hist)
        pairs=entry['candidates']
        members=[data['members'][name+'@'+v] for name,v in pairs]
        candidates=[dict(name=name,version=v,integrity=member['integrity'],digest=member['digest']) for (name,v),member in zip(pairs,members)]
        w=dict(index=i,at=at,version=entry['version'],evaluation=testing,candidates=candidates)
        best,prob,scores,global_origins,local=policy(w,hist,arm)
        saved=run['records'][index]
        raw=base64.b64decode(saved['raw'],validate=True)
        row=json.loads(raw)
        assert row['previous']==anchor and row['window']==w
        anchor=sha(raw)
        anchors.append(anchor)
        d=row['decision']
        names=[c['name'] for c in candidates]
        ctx=dict(tenant=tenant,provider=provider,window=i,version=w['version'],evaluation=testing,candidates=candidates,
                 scores=scores,globalOrigins=global_origins,localOrigins=local)
        rid=d['id']
        assert re.fullmatch(r'decision\.[0-9a-f-]{36}',rid) and rid not in ids
        ids.add(rid)
        node=provider+'@'+w['version']
        expected=dict(nodeId=node,taskType='release-triage',chosenModel=best,candidates=names,policyVersion=protocol['version']+'/'+arm,
            predictions=prob,behaviorProbabilities={n:int(n==best) for n in names},context=ctx,
            budget=dict(tokens=0,cost=1,wallClockMs=60000),id=rid,at=at)
        prior.same_numbers(d,expected)
        j=names.index(best)
        ref=candidates[j]
        assert row['manifest']==members[j]['bytes']
        manifest=base64.b64decode(row['manifest'],validate=True)
        assert sha(manifest)==ref['digest'] and 0<len(manifest)<=65536
        decl=json.loads(manifest).get('dependencies',{}).get(provider)
        outcome=status(decl,w['version'])
        goal_bytes=base64.b64decode(saved['goal'],validate=True)
        assert sha(goal_bytes)==row['goalDigest']
        ident=dict(tenantId=tenant,instanceId=node,occurrence='read/'+best+'@'+ref['version'])
        op='op1.'+sha(encode(list(ident.values())).encode())
        bound=sha(json.dumps(['read-release-manifest',dict(provider=provider,upstream=w['version'],consumer=ref)],
                            sort_keys=True,ensure_ascii=False,separators=(',',':')).encode())
        lease=row['lease']
        aid=lease['attemptId']
        assert lease['operationId']==op and op not in opids
        assert re.fullmatch(r'attempt\.[0-9a-f-]{36}',aid) and aid not in attempts
        attempts.add(aid);opids.add(op)
        assert row['operation']==dict(id=op,identity=ident,binding=bound,cancelRequested=False,state='tool-completed',
          attempts=[dict(id=aid,state='tool-completed',startedAt=at,updatedAt=at,evidence=ref['digest'],receiptId=rid)])
        assert json.loads(goal_bytes)==dict(schema='release-triage-verdict.v1',tenant=tenant,provider=provider,upstream=w['version'],
            ref=ref,sourceDecision=rid,operation=op,attempt=aid,status=outcome,range=decl)
        costs=row['costs']
        assert set(costs)=={'tokens','money','reasoningMs','actionMs','waitingMs'} and costs['tokens']==0 and costs['money'] is None
        for field in ('reasoningMs','actionMs','waitingMs'):
            assert math.isfinite(costs[field]) and costs[field]>=0
            m[field]+=costs[field]
        event=run['outcomes']['records'][index]
        assert event['sequence']==index+1 and event['at']==at and event['decision']==d and event['nodeId']==node
        assert event['evidenceKind']=='tool-completed' and event['chosenPropensity']==1 and event['chosenModel']==best
        assert event['quality']==event['outcome']==int(outcome=='excluded') and event['costs']==costs
        truths=[status(json.loads(base64.b64decode(source['bytes'])).get('dependencies',{}).get(provider),w['version'])
                for source in members]
        m['attainable']+=int('excluded' in truths)
        m['contested']+=int(len(names)>1)
        m['unselected']+=len(names)-1
        m['candidates']+=len(names)
        m['predictionSquaredError']+=sum((prob[n]-int(s=='excluded'))**2 for n,s in zip(names,truths))
        m['reads']+=1
        m['bytes']+=len(manifest)
        m['alerts' if outcome=='excluded' else outcome]+=1
        if testing:trace.append(dict(upstream=w['version'],chosen=best,outcome=outcome,candidates=names))
        hist.append(dict(id=rid,name=best,range=decl,version=ref['version'],offered=names,eval=testing))
    assert len(hist)==run['completed']==len(run['records'])==len(run['outcomes']['records'])
    assert set(run['outcomes']['consumed'])==ids and run['outcomes']['pending']==[] and run['outcomes']['sequence']==len(hist)
    assert run['anchor']==anchor and run['segments'][-1]['anchor']==anchor
    if run['resumed']:
        n=training['reads']
        assert len(run['segments'])==2 and run['resumed']==dict(completed=n,anchor=anchors[n-1])
        assert run['segments'][0]['completed']==n and run['segments'][0]['anchor']==anchors[n-1]
    else:assert len(run['segments'])==1
    assert run['segments'][-1]['completed']==len(hist)
    for m in (training,evaluation):
        m['netAlertUnits']=m['alerts']-.25*m['reads']
        m['brier']=m.pop('predictionSquaredError')/m['candidates'] if m['candidates'] else None
        assert m['reads']==sum(m[k] for k in ('alerts','allowed','absent','unsupported'))
    cpu=sum(segment['cpuMs'] for segment in run['segments'])
    wall=run['hostWallMs']
    assert all(math.isfinite(t) and t>=0 for t in [wall,*[s['cpuMs'] for s in run['segments']]])
    return dict(training=training,evaluation=evaluation,trace=trace,cpuMs=cpu,wallMs=wall,budgetPass=cpu<=5000 and wall<=60000)


def study(folder):
    verify()
    for file,digest in json.loads((here/'binding.json').read_bytes()).items():
        assert sha((here/file).read_bytes())==digest,file
    results={}
    files=set()
    for provider in protocol['streams']:
        arms={}
        for arm in protocol['arms']:
            file=provider+'-'+arm+'.json.gz'
            files.add(file)
            arms[arm]=score(unpack(folder/file),provider,arm)
        assert len({(a['training']['alerts'],a['training']['reads'],a['evaluation']['reads']) for a in arms.values()})==1
        active=arms['active']['evaluation']
        coverage=active['contested']>=10 and active['attainable']>=1
        effects={arm:dict(changed=sum(a['chosen']!=b['chosen'] for a,b in zip(arms['active']['trace'],v['trace'],strict=True)),
                          alertDelta=active['alerts']-v['evaluation']['alerts']) for arm,v in arms.items() if arm!='active'}
        gate=coverage and all(a['budgetPass'] for a in arms.values()) and all(x['alertDelta']>0 for x in effects.values())
        results[provider]=dict(coverage=coverage,gate=gate,activeAgainst=effects,arms=arms)
    assert files=={p.name for p in folder.glob('*.json.gz')}
    return dict(binding=sha((here/'binding.json').read_bytes()),streams=results)


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--runs',type=Path,default=here/'runs')
    parser.add_argument('--out',type=Path,default=here/'results.json')
    args=parser.parse_args()
    result=study(args.runs)
    if args.out.exists():assert json.loads(args.out.read_bytes())==result
    else:
        with args.out.open('x',encoding='utf8',newline='\n') as out:out.write(json.dumps(result,indent=2)+'\n')
    for name,r in result['streams'].items():
        print(name,'coverage',r['coverage'],'gate',r['gate'],{k:v['evaluation']['alerts'] for k,v in r['arms'].items()})
