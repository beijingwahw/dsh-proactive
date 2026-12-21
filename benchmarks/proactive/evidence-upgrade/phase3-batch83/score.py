"""Independent chronological reference for the verified-yield study."""
import argparse
import copy
import importlib.util
import json
import math
from pathlib import Path

here=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('world_reference',here.parent/'phase3-batch82/score.py')
prior=importlib.util.module_from_spec(spec)
spec.loader.exec_module(prior)
core=prior.core
core.here=here
protocol=core.protocol=prior.protocol=json.loads((here/'protocol.json').read_bytes())
models={'yield','age','public','frozen','reset','shuffled','volume'}

def observed(frames,records):
    # The primary verifier checks the publication catalog, complete operation
    # history and actual file contents. Both allowed and disallowed are goals.
    goals=[]
    for f,row in zip(frames,records):
        assert len(row['offers'])==len(f['events'])
        current=[]
        for (_,version),step in zip(f['events'],row['offers']):
            known=core.truth(f['decl'],version) is not None and step['fact'] is not None
            assert known==(step['goal'] is not None)
            current.append(step['decision']['id'] if known else None)
        goals.append(current)
    return goals

def path_at(frames,goals,start,h):
    end=start
    while end<len(frames) and end<start+h and frames[end]['ref']==frames[start]['ref']:
        end+=1
    hits=[j-start for j in range(start,end) if frames[j]['events']]
    labels=[g for week in goals[start:end] for g in week]
    return dict(weeks=end-start,first=min(hits,default=None),goals=[g for g in labels if g is not None],missing=labels.count(None))

def estimate(frames,goals,i,h,arm):
    train=protocol['train']
    until=min(i,train) if arm=='frozen' else i
    slots=[j for j in range(until-h+1) if frames[j]['risk']] if not (arm=='reset' and i>=train) else []
    origins=list(slots)
    if arm=='shuffled':
        begin=sum(j+h<=train for j in slots)
        for k in range(begin,len(slots)-3,4):
            origins[k:k+4]=slots[k:k+4][::-1]
    def group(j):
        age=frames[j]['age']
        bucket='0' if age==0 else '1-3' if age<4 else '4+'
        if arm=='age':return bucket
        count=-1 if not j else len(frames[j-1]['events']) if arm=='public' else sum(x is not None for x in goals[j-1])
        return bucket+'/'+str(min(2,count))
    rows=[dict(slot=s,origin=o,**path_at(frames,goals,o,h)) for s,o in zip(slots[-32:],origins[-32:])]
    local=[r for r in rows if group(r['slot'])==group(i)]
    pseudo=[dict(first=None,weeks=h,goals=[],missing=0),dict(first=0,weeks=h,goals=['prior'],missing=0)]
    # Explicit probability mass for each trajectory, independent of the actor's nested means.
    all_rows=pseudo+rows+local
    weights=[3/((len(rows)+2)*(len(local)+3))]*(len(rows)+2)+[1/(len(local)+3)]*len(local)
    assert math.isclose(sum(weights),1)
    def mean(fn):return sum(w*fn(r) for w,r in zip(weights,all_rows))
    c,w=protocol['readCost'],protocol['coldPremium']
    def paid(r,d):
        before=r['first'] is not None and r['first']<d
        prefetch=d<h and d<r['weeks'] and not before
        return (before or prefetch)*c+before*w
    costs=[mean(lambda r:paid(r,d)) for d in range(1,h+1)]
    count=mean(lambda r:len(r['goals']))
    value=w*count if arm=='volume' else min(costs)
    return dict(group=group(i),oneWeek=mean(lambda r:r['first']==0),demandWithin=mean(lambda r:r['first'] is not None),
                expectedVerified=count,expectedMissing=mean(lambda r:r['missing']),delayCosts=costs,
                waitCost=min(costs),readCost=c,wantRead=value>c+1e-12,evidence=rows)

def score(run,panel,arm,frames):
    records=run['records']
    labels=observed(frames,records)
    uses=0
    def reference(f,i,a,h):
        nonlocal uses
        if a in models:
            p=estimate(f,labels,i,h,a)
            uses+=len(p['evidence'])
        else:
            p=prior.reconstruct(f,records,i,a,h)
            if a=='world':uses+=2*len(p['evidence']['sources'])
        return p
    m=core.evaluate(run,panel,arm,frames,reference,protocol['version'])
    assert run.get('modelUpdates',0)==uses
    wall=run['hostWallMs']
    assert math.isfinite(wall) and wall>=m['wallMs']
    m.update(hostWallMs=wall,pathInclusions=uses if arm in models else 0,worldUpdates=uses if arm=='world' else 0,
             budgetPass=uses<=6000 and m['cpuMs']<=5000 and wall<=60000)
    if arm in models:
        errors=[]
        missing_errors=[]
        burst=0
        for i in range(protocol['train'],len(frames)):
            if not frames[i]['risk']:continue
            d=records[i]['advance']['decision']
            saved=d['context']['forecast']
            outcome=path_at(frames,labels,i,min(protocol['horizon'],len(frames)-i))
            errors.append(saved['expectedVerified']-len(outcome['goals']))
            missing_errors.append(saved['expectedMissing']-outcome['missing'])
            burst+=len(outcome['goals'])>1
        avg=lambda seq:sum(seq)/len(seq) if seq else None
        m.update(verifiedCountMAE=avg(list(map(abs,errors))),verifiedCountBias=avg(errors),
                 missingCountMAE=avg(list(map(abs,missing_errors))),countRiskWeeks=len(errors),multiVerdictWeeks=burst)
    return m

def study(runs):
    core.binding=core.sha((here/'binding.json').read_bytes())
    for file,digest in json.loads((here/'binding.json').read_bytes()).items():
        assert core.sha((here/file).read_bytes())==digest,file
    result={}
    checks=[]
    for panel in protocol['panels']:
        frames=core.frames_for(panel)
        metrics,decisions={},{}
        for arm in protocol['arms']:
            run=core.unpack(runs/(panel['id']+'-'+arm+'.json.gz'))
            measure=lambda r:score(r,panel,arm,frames)
            metrics[arm]=measure(run)
            decisions[arm]=[r['advance']['decision'] for r in run['records'][protocol['train']:]]
            if arm=='yield' and not checks and any(step.get('goal') for row in run['records'] for step in row['offers']):
                checks=core.tamper_controls(run,measure)
                for name in ('count','delay','coverage','origin','updates'):
                    bad=copy.deepcopy(run)
                    d=next(r['advance']['decision']['context']['forecast'] for r in bad['records'][protocol['train']:]
                           if r['advance']['decision']['context']['forecast']['evidence'])
                    if name=='count':d['expectedVerified']+=1
                    elif name=='delay':d['delayCosts'][0]+=1
                    elif name=='coverage':d['expectedMissing']+=1
                    elif name=='origin':d['evidence'][0]['origin']=len(frames)-1
                    else:bad['modelUpdates']+=1
                    try:measure(bad)
                    except AssertionError:checks.append(name)
                    else:raise AssertionError('accepted '+name)
        def compare(a):
            pairs=list(zip(decisions['yield'],decisions[a]))
            common=[(x,y) for x,y in pairs if x['candidates']==y['candidates']==['read','wait']]
            fields=dict(common=len(common),changedOnCommon=sum(x['chosenModel']!=y['chosenModel'] for x,y in common),
                        changedWeeks=sum(x['chosenModel']!=y['chosenModel'] for x,y in pairs))
            if a in models:
                fields['countChangedOnCommon']=sum(abs(x['context']['forecast']['expectedVerified']-
                     y['context']['forecast']['expectedVerified'])>1e-12 for x,y in common)
            return fields
        costs={a:m['cost']['1'] for a,m in metrics.items()}
        accurate=all(m['offers']==m['yes']+m['no'] and m['missing']==0 for m in metrics.values())
        passed=accurate and all(m['budgetPass'] for m in metrics.values()) and all(costs['yield']<v for a,v in costs.items() if a!='yield')
        gate=passed if metrics['yield']['offers'] else None
        result[panel['id']]=dict(arms=metrics,changes={a:compare(a) for a in protocol['arms'][1:]},gate=gate)
        print(panel['id'],metrics['yield']['offers'],costs,gate)
    gates=[v['gate'] for v in result.values() if v['gate'] is not None]
    return dict(binding=core.binding,panels=result,tamper=checks,gate=bool(gates) and all(gates),
                inference='Direct replay on immutable exogenous releases. Deterministic behavior leaves unchosen actions outside logged support.')

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--runs',type=Path,default=here/'runs')
    parser.add_argument('--out',type=Path,default=here/'results.json')
    args=parser.parse_args()
    report=study(args.runs)
    if args.out.exists():
        assert json.loads(args.out.read_bytes())==report
    else:
        with args.out.open('x',encoding='utf8',newline='\n') as out:
            json.dump(report,out,indent=2)
            out.write('\n')
