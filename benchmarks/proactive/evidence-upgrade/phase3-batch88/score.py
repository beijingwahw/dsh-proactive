"""Independent policy and outcome replay; no model predictions are generated at settlement."""
import argparse
import base64
import importlib.util
import json
import math
import re
from pathlib import Path
from audit import here,protocol,data,verify,sha,ms,unpack

spec=importlib.util.spec_from_file_location('range_truth',here.parent/'phase3-batch80/score.py')
truth=importlib.util.module_from_spec(spec);spec.loader.exec_module(truth)
encode=lambda v:json.dumps(v,ensure_ascii=False,separators=(',',':'))
decode=lambda text:base64.b64decode(text,validate=True)
skip='@skip'


def label(declaration,version):
    match=truth.truth(declaration,version)
    if match is None:return 'absent' if declaration is None else 'unsupported'
    return 'allowed' if match else 'excluded'


def plan(w,history,arm,price,ordinal):
    names=sorted(c['name'] for c in w['candidates'])
    select=lambda rows:min(names,key=lambda n:(sum(h['name']==n for h in rows),n))
    fixed=arm in ('always','never')
    slots=[] if arm=='reset' else [h for h in history if arm!='frozen' or not h['eval']]
    outcomes=list(slots)
    if arm=='shuffled':
        k=next((j for j,h in enumerate(slots) if h['eval']),len(slots))
        for i in range(k,len(slots)-3,4):outcomes[i:i+4]=slots[i:i+4][::-1]
    history_pairs=list(zip(slots,outcomes))
    refs=lambda pairs:[[s['id'],o['id']] for s,o in pairs]
    def positive(o):return int(arm!='erased' and label(o['declaration'],w['version'])=='excluded')
    global_origins=[];local={};prob={skip:0}
    if fixed:
        prob.update({n:None for n in names})
    else:
        pool=history_pairs[-24:]
        prior=(sum(positive(o) for _,o in pool)+1)/(len(pool)+3)
        global_origins=refs(pool)
        for c in w['candidates']:
            n=c['name']
            sub=[(s,o) for s,o in history_pairs if s['name']==n][-6:]
            same_major=lambda s:int(s['version'].split('.')[0]==c['version'].split('.')[0])
            prob[n]=(2*prior+sum((1+same_major(s))*positive(o) for s,o in sub))/(2+sum(1+same_major(s) for s,_ in sub))
            local[n]=refs(sub)
    if not w['evaluation']:choice,reason=select(history),'training'
    elif fixed:choice,reason=(names[0] if arm=='always' else skip),'static'
    else:
        best=names[0]
        for n in names:
            if prob[n]>prob[best]+1e-12:best=n
        if arm=='forced':choice,reason=best,'forced'
        elif prob[best]>price+1e-12:choice,reason=best,'positive-margin'
        elif arm!='myopic' and ordinal%8==0 and w['remaining']>4:choice,reason=select(slots),'probe'
        else:choice,reason=skip,'price'
    return choice,reason,prob,global_origins,local


def metrics():
    return {k:0 for k in ('opportunities','empty','contested','attainable','candidates','skips','reads','bytes','alerts',
                          'allowed','absent','unsupported','unread','forecasts','squaredError','probes','reasoningMs','actionMs','waitingMs')}


def score(run,provider,arm,price):
    tenant='weekly-review/'+provider
    assert (run['arm'],run['provider'],run['tenant'],run['price'])==(arm,provider,tenant,price)
    assert run['binding']==sha((here/'binding.json').read_bytes())
    training,evaluation=metrics(),metrics()
    trace,history,anchors=[],[],[]
    ids,attempts,operations=set(),set(),set()
    windows=data['streams'][provider]
    preceding=None
    for i,row in enumerate(windows):
        testing=row['at']>ms(protocol['split'])
        m=evaluation if testing else training
        if not row['candidates']:
            m['empty']+=1
            continue
        m['opportunities']+=1
        pairs=row['candidates']
        mem=[data['members'][name+'@'+v] for name,v in pairs]
        refs=[dict(name=n,version=v,integrity=s['integrity'],digest=s['digest']) for (n,v),s in zip(pairs,mem)]
        w=dict(index=i,at=row['at'],version=row['version'],remaining=len(windows)-i,evaluation=testing,candidates=refs)
        ordinal=m['opportunities'] if testing else 0
        chosen,reason,p,origins,local=plan(w,history,arm,price,ordinal)
        saved=run['records'][len(anchors)]
        raw=decode(saved['raw'])
        event=json.loads(raw)
        assert event['previous']==preceding
        preceding=sha(raw);anchors.append(preceding)
        d=event['decision'];rid=d['id'];assert d==json.loads(decode(saved['original']))
        assert re.fullmatch(r'decision\.[0-9a-f-]{36}',rid) and rid not in ids
        ids.add(rid)
        names=[r['name'] for r in refs]
        ctx=dict(tenant=tenant,provider=provider,window=w,price=price,ordinal=ordinal,reason=reason,globalOrigins=origins,localOrigins=local)
        node=provider+'/'+str(row['at'])
        expected=dict(id=rid,at=row['at'],taskType='weekly-release-review',nodeId=node,policyVersion=protocol['version']+'/'+arm,
            chosenModel=chosen,candidates=names+[skip],predictions=p,behaviorProbabilities={n:int(n==chosen) for n in names+[skip]},
            context=ctx,budget=dict(tokens=0,cost=price,wallClockMs=60000))
        truth.same_numbers(d,expected)
        docs=[json.loads(decode(s['bytes'])) for s in mem]
        declarations=[doc.get('dependencies',{}).get(provider) for doc in docs]
        actual=[label(v,w['version']) for v in declarations]
        m['attainable']+=int('excluded' in actual)
        m['contested']+=int(len(names)>1);m['candidates']+=len(names)
        for n,v in zip(names,actual):
            if p[n] is not None:
                m['forecasts']+=1
                m['squaredError']+=(d['predictions'][n]-int(v=='excluded'))**2
        cost=event['costs'];assert cost['tokens']==0 and cost['money'] is None
        for f in ('reasoningMs','actionMs','waitingMs'):
            assert type(cost[f]) in (float,int) and math.isfinite(cost[f]) and cost[f]>=0
            m[f]+=cost[f]
        outcome='not-executed'
        if chosen==skip:
            assert event['operation'] is None and event['manifest'] is None and saved['goal'] is None
            assert event['outcome']==dict(kind='not-executed') and cost['actionMs']==cost['waitingMs']==0
            m['skips']+=1
        else:
            j=names.index(chosen);ref=refs[j];outcome=actual[j]
            assert event['manifest']==mem[j]['bytes']
            contents=decode(event['manifest']);assert sha(contents)==ref['digest'] and 0<len(contents)<=65536
            goalraw=decode(saved['goal'])
            ident=dict(tenantId=tenant,instanceId=node,occurrence='review/'+chosen+'@'+ref['version'])
            op='op1.'+sha(encode(list(ident.values())).encode())
            aid=event['operation']['attempts'][0]['id']
            assert op not in operations and aid not in attempts and re.fullmatch(r'attempt\.[0-9a-f-]{36}',aid)
            operations.add(op);attempts.add(aid)
            bound=sha(json.dumps(['read-release-manifest',dict(provider=provider,upstream=w['version'],consumer=ref)],
                ensure_ascii=False,sort_keys=True,separators=(',',':')).encode())
            assert event['operation']==dict(id=op,identity=ident,binding=bound,state='tool-completed',cancelRequested=False,
                attempts=[dict(id=aid,state='tool-completed',startedAt=w['at'],updatedAt=w['at'],evidence=ref['digest'],receiptId=rid)])
            assert event['outcome']==dict(kind='tool-completed',status=outcome,goalDigest=sha(goalraw))
            assert json.loads(goalraw)==dict(schema='paid-declaration.v1',tenant=tenant,upstream=w['version'],provider=provider,ref=ref,
                range=declarations[j],status=outcome,sourceDecision=rid,operation=op,attempt=aid)
            m['reads']+=1;m['bytes']+=len(contents)
            m['alerts' if outcome=='excluded' else outcome]+=1
            history.append(dict(id=rid,name=chosen,version=ref['version'],declaration=declarations[j],eval=testing))
        m['probes']+=int(reason=='probe');m['unread']+=len(names)-int(chosen!=skip)
        settled=event['settled']
        assert settled['decision']==d and settled['at']==w['at'] and settled['sequence']==1
        assert settled['nodeId']==node and settled['chosenModel']==chosen and settled['taskType']==d['taskType']
        assert settled['evidenceKind']==event['outcome']['kind'] and settled['chosenPropensity']==1 and settled['costs']==cost
        assert settled['quality']==int(outcome=='excluded')
        assert settled['outcome']==(None if chosen==skip else int(outcome=='excluded'))
        assert settled['arms']==[dict(modelId=n,estimatedProb=d['predictions'][n],wilsonLower=0,samples=0,chosen=n==chosen) for n in names+[skip]]
        if testing: trace.append(dict(index=i,choice=chosen,reason=reason,outcome=outcome,net=int(outcome=='excluded')-price*int(chosen!=skip)))
    assert len(anchors)==len(run['records']) and run['anchor']==preceding
    segments=run['segments']
    assert segments[-1]['anchor']==preceding and segments[-1]['count']==len(anchors) and segments[-1]['paid']==len(history)
    if run['resumed']:
        n=training['opportunities']
        assert len(segments)==2 and segments[0]['paid']==training['reads']
        assert run['resumed']==dict(count=n,anchor=anchors[n-1]) and segments[0]['anchor']==anchors[n-1] and segments[0]['count']==n
    else:assert len(segments)==1
    for m in (training,evaluation):
        assert m['opportunities']==m['reads']+m['skips'] and m['reads']==sum(m[k] for k in ('alerts','allowed','absent','unsupported'))
        m['net']=m['alerts']-price*m['reads']
        error=m.pop('squaredError');m['brier']=error/m['forecasts'] if m['forecasts'] else None
        m['oracleNet']=m['attainable']*(1-price)
    wall=run['hostWallMs'];cpu=sum(s['cpuMs'] for s in segments)
    assert math.isfinite(wall) and wall>=0 and all(math.isfinite(s['cpuMs']) and s['cpuMs']>=0 for s in segments)
    return dict(training=training,evaluation=evaluation,trace=trace,cpuMs=cpu,hostWallMs=wall,budgetPass=cpu<=5000 and wall<=60000)


def study(directory):
    verify()
    for name,digest in json.loads((here/'binding.json').read_bytes()).items():
        assert sha((here/name).read_bytes())==digest,name
    cells={};files=set()
    for provider in protocol['streams']:
        cells[provider]={}
        for price in protocol['prices']:
            arms={}
            for arm in protocol['arms']:
                name=f'{provider}-{price}-{arm}.json.gz';files.add(name)
                arms[arm]=score(unpack(directory/name),provider,arm,price)
            assert len({(v['training']['reads'],v['training']['alerts'],v['training']['bytes'],v['evaluation']['attainable']) for v in arms.values()})==1
            t=arms['probe']['evaluation'];a=arms['probe']['trace']
            effects={}
            for arm,result in arms.items():
                if arm=='probe':continue
                diffs=[x['net']-y['net'] for x,y in zip(a,result['trace'],strict=True)]
                at_probe=sum(d for d,x in zip(diffs,a) if x['reason']=='probe')
                effects[arm]=dict(netDelta=sum(diffs),atProbe=at_probe,otherWindows=sum(diffs)-at_probe,
                    changedChoices=sum(x['choice']!=y['choice'] for x,y in zip(a,result['trace'],strict=True)))
                assert sum(diffs)==t['net']-result['evaluation']['net']
            ceilings={s:t['oracleNet']-arms[s]['evaluation']['net'] for s in ('always','never')}
            coverage=t['opportunities']>=10 and all(v>0 for v in ceilings.values())
            gate=coverage and all(v['budgetPass'] for v in arms.values()) and all(d['netDelta']>0 for d in effects.values())
            cells[provider][str(price)]=dict(arms=arms,effects=effects,headroom=ceilings,coverage=coverage,gate=gate)
    assert {p.name for p in directory.glob('*.json.gz')}==files
    return dict(binding=sha((here/'binding.json').read_bytes()),cells=cells)


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--runs',type=Path,default=here/'runs')
    parser.add_argument('--out',type=Path,default=here/'results.json')
    args=parser.parse_args();result=study(args.runs)
    if args.out.exists():assert json.loads(args.out.read_bytes())==result
    else:
        with args.out.open('x',encoding='utf8',newline='\n') as f:f.write(json.dumps(result,indent=2)+'\n')
    for name,cells in result['cells'].items():
        for p,c in cells.items():print(name,p,c['coverage'],c['gate'],{a:v['evaluation']['net'] for a,v in c['arms'].items()})
