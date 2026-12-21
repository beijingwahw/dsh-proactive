"""Recovery equivalence, tamper rejection, and hindsight headroom on the fixed audit tasks."""
import argparse
import base64
import copy
import json
from pathlib import Path
import runpy

from score import data, encode, here, protocol, score, sha, split, status, study, unpack

bounds=runpy.run_path(str(here.parents[1]/'decision-headroom.py'))['decision_headroom']


def matched_payloads(run):
    ordinals={}
    actions=[]
    for i,record in enumerate(run['records']):
        row=json.loads(base64.b64decode(record['raw']))
        d=copy.deepcopy(row['decision'])
        rid=d.pop('id')
        ctx=d['context']
        def normalize(pairs):
            return [[ordinals[left],ordinals[right]] for left,right in pairs]
        ctx['globalOrigins']=normalize(ctx['globalOrigins'])
        ctx['localOrigins']={n:normalize(p) for n,p in ctx['localOrigins'].items()}
        goal=json.loads(base64.b64decode(record['goal']))
        goal.pop('attempt');goal.pop('sourceDecision')
        actions.append((d,row['manifest'],row['operation']['id'],row['operation']['binding'],goal))
        ordinals[rid]=i
    return actions


def tamper(provider):
    original=unpack(here/'runs'/(provider+'-active.json.gz'))
    faults=['rehash-goal','wrong-probability','relinked-origin','rewritten-prediction','unbought-manifest','cutoff-anchor']
    for fault in faults:
        run=copy.deepcopy(original)
        if fault=='cutoff-anchor':
            run['resumed']['anchor']='0'*64
        else:
            k=next(i for i,r in enumerate(run['records'])
                   if (d:=json.loads(base64.b64decode(r['raw']))['decision'])['context']['evaluation']
                   and d['context']['globalOrigins'] and len(d['candidates'])>1)
            saved=run['records'][k]
            row=json.loads(base64.b64decode(saved['raw']))
            d=row['decision']
            if fault=='rehash-goal':
                g=json.loads(base64.b64decode(saved['goal']))
                g['status']='allowed' if g['status']=='excluded' else 'excluded'
                raw=encode(g).encode()
                saved['goal']=base64.b64encode(raw).decode()
                row['goalDigest']=sha(raw)
                event=run['outcomes']['records'][k]
                event['quality']=event['outcome']=int(g['status']=='excluded')
            elif fault=='wrong-probability':
                d['behaviorProbabilities']={n:1/len(d['candidates']) for n in d['candidates']}
            elif fault=='relinked-origin': d['context']['globalOrigins'][0][1]=d['id']
            elif fault=='rewritten-prediction':d['predictions'][d['chosenModel']]=.123456789
            else:
                alt=next(c for c in d['context']['candidates'] if c['name']!=d['chosenModel'])
                row['manifest']=data['members'][alt['name']+'@'+alt['version']]['bytes']
            run['outcomes']['records'][k]['decision']=d
            previous=row['previous']
            for j in range(k,len(run['records'])):
                target=run['records'][j]
                obj=row if j==k else json.loads(base64.b64decode(target['raw']))
                obj['previous']=previous
                raw=encode(obj).encode()
                target['raw']=base64.b64encode(raw).decode()
                previous=sha(raw)
            run['segments'][-1]['anchor']=run['anchor']=previous
        try:score(run,provider,'active')
        except AssertionError:continue
        raise AssertionError('accepted '+fault)
    return faults


def headroom(provider,reference):
    tasks,unresolved=[],[]
    for entry in data['streams'][provider]:
        if not entry['candidates'] or entry['at']<split:continue
        labels={}
        for name,version in entry['candidates']:
            m=data['members'][name+'@'+version]
            declaration=json.loads(base64.b64decode(m['bytes'])).get('dependencies',{}).get(provider)
            labels[name]=status(declaration,entry['version'])
        d=reference[len(tasks)]
        assert d['upstream']==entry['version']
        tasks.append((entry['version'],d['chosen'],{n:(int(s=='excluded'),)*2 for n,s in labels.items()}))
        unresolved.append((entry['version'],d['chosen'],{n:(int(s=='excluded'),int(s in ('excluded','unsupported'))) for n,s in labels.items()}))
    return dict(verifiedAlertUnits=bounds(tasks),allowingUnsupportedToExclude=bounds(unresolved))


def verify_pair(other):
    first,repeat=study(here/'runs'),study(other)
    total, decisions, goals=0,0,0
    ceilings={}
    for provider,r in first['streams'].items():
        ceilings[provider]=headroom(provider,r['arms']['static']['trace'])
        assert ceilings[provider]['verifiedAlertUnits']['upper']==r['arms']['static']['evaluation']['attainable']-r['arms']['static']['evaluation']['alerts']
        for arm in protocol['arms']:
            filename=provider+'-'+arm+'.json.gz'
            observed=unpack(here/'runs'/filename)
            uninterrupted=unpack(other/filename)
            assert observed['resumed'] and uninterrupted['resumed'] is None
            x,y=matched_payloads(observed),matched_payloads(uninterrupted)
            assert x==y
            assert set(observed['outcomes']['consumed']).isdisjoint(uninterrupted['outcomes']['consumed'])
            total+=1;decisions+=len(x);goals+=sum(item[-1]['status']=='excluded' for item in x)
    return dict(restartedPairs=total,matchedDecisions=decisions,matchedExclusionsIncludingTraining=goals,
                tamperRejected=tamper('minimatch'),staticHeadroom=ceilings)


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('uninterrupted',type=Path)
    parser.add_argument('--out',type=Path,default=here/'verification.json')
    args=parser.parse_args()
    result=verify_pair(args.uninterrupted)
    if args.out.exists():assert json.loads(args.out.read_bytes())==result
    else:
        with args.out.open('x',encoding='utf8',newline='\n') as out:out.write(json.dumps(result,indent=2)+'\n')
    print(result['restartedPairs'],result['matchedDecisions'],result['matchedExclusionsIncludingTraining'],result['tamperRejected'])
