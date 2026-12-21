"""Compare uninterrupted and restored trials at decision level; challenge evidentiary checks."""
import argparse
import base64
import copy
import json
from pathlib import Path
from score import here, protocol, study, score, unpack, decode, encode, sha


def signature(run):
    ids={}; steps=[]
    for i,item in enumerate(run['records']):
        row=json.loads(decode(item['raw']))
        decision=copy.deepcopy(row['decision'])
        rid=decision.pop('id');ctx=decision['context']
        map_refs=lambda pairs:[[ids[s],ids[o]] for s,o in pairs]
        ctx['globalOrigins']=map_refs(ctx['globalOrigins'])
        ctx['localOrigins']={n:map_refs(v) for n,v in ctx['localOrigins'].items()}
        goal=json.loads(decode(item['goal'])) if item['goal'] else None
        if goal:
            del goal['attempt'],goal['sourceDecision']
        op=row['operation']
        steps.append((decision,row['manifest'],(op['id'],op['state'],op['binding']) if op else None,goal,
                      row['outcome']['kind'],row['settled']['outcome']))
        ids[rid]=i
    return steps,set(ids)


def tamper():
    faults=['forged-skip-reward','skip-read','skip-goal','read-verdict','substitute-forecast','wrong-price','future-evidence','behavior-probability']
    for fault in faults:
        provider='picomatch' if fault.startswith('skip') or fault=='forged-skip-reward' else 'ajv'
        arm='probe';price=.25
        run=unpack(here/'runs'/f'{provider}-{price}-{arm}.json.gz')
        rows=[json.loads(decode(item['raw'])) for item in run['records']]
        skip=fault in ('skip-read','skip-goal','forged-skip-reward')
        i=next(i for i,r in enumerate(rows) if r['decision']['context']['window']['evaluation'] and (r['manifest'] is None)==skip)
        row=rows[i];d=row['decision'];item=run['records'][i]
        if fault=='forged-skip-reward':row['settled']['outcome']=row['settled']['quality']=1
        elif fault=='skip-read':row['manifest']=next(r['manifest'] for r in rows if r['manifest'])
        elif fault=='skip-goal':item['goal']=next(s['goal'] for s in run['records'] if s['goal'])
        elif fault=='read-verdict':
            goal=json.loads(decode(item['goal']))
            goal['status']='allowed' if goal['status']=='excluded' else 'excluded'
            g=encode(goal).encode();item['goal']=base64.b64encode(g).decode()
            row['outcome'].update(goalDigest=sha(g),status=goal['status'])
            row['settled']['outcome']=row['settled']['quality']=int(goal['status']=='excluded')
        elif fault=='wrong-price':d['context']['price']=d['budget']['cost']=.12
        elif fault=='future-evidence':d['context']['globalOrigins'][0][1]=d['id']
        elif fault=='substitute-forecast':
            d['predictions'][d['chosenModel']]=.123456789
            next(a for a in row['settled']['arms'] if a['chosen'])['estimatedProb']=.123456789
        else:d['behaviorProbabilities']={n:1/len(d['candidates']) for n in d['candidates']}
        row['settled']['decision']=d
        item['original']=base64.b64encode(encode(d).encode()).decode()
        previous=row['previous']
        for j in range(i,len(rows)):
            rows[j]['previous']=previous;raw=encode(rows[j]).encode()
            run['records'][j]['raw']=base64.b64encode(raw).decode();previous=sha(raw)
        run['segments'][-1]['anchor']=run['anchor']=previous
        try:score(run,provider,arm,price)
        except AssertionError:continue
        raise AssertionError('accepted '+fault)
    return faults


def compare(folder):
    assert folder.resolve()!=(here/'runs').resolve()
    primary,second=study(here/'runs'),study(folder)
    trials=decisions=skips=alerts=0
    for provider in protocol['streams']:
        for price in protocol['prices']:
            for arm in protocol['arms']:
                name=f'{provider}-{price}-{arm}.json.gz'
                a,b=unpack(here/'runs'/name),unpack(folder/name)
                assert a['resumed'] and b['resumed'] is None
                s,x=signature(a);t,y=signature(b)
                assert s==t and x.isdisjoint(y)
                v=primary['cells'][provider][str(price)]['arms'][arm]
                w=second['cells'][provider][str(price)]['arms'][arm]
                assert v['trace']==w['trace'] and v['budgetPass'] and w['budgetPass']
                for phase in ('training','evaluation'):
                    nondeterministic={'reasoningMs','actionMs','waitingMs'}
                    assert {k:z for k,z in v[phase].items() if k not in nondeterministic}=={k:z for k,z in w[phase].items() if k not in nondeterministic}
                trials+=1;decisions+=len(s);skips+=sum(z[3] is None for z in s);alerts+=sum(z[-1]==1 for z in s)
    return dict(runPairs=trials,matchedDecisions=decisions,matchedUnexecuted=skips,matchedExclusionsIncludingTraining=alerts,rejected=tamper())


if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('folder',type=Path)
    args=parser.parse_args();result=compare(args.folder);dest=here/'verification.json'
    if dest.exists():assert json.loads(dest.read_bytes())==result
    else:
        with dest.open('x',encoding='utf8',newline='\n') as out:out.write(json.dumps(result,indent=2)+'\n')
    print(result)
